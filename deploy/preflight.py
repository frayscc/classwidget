"""Read-only checks for a local ClassWidget Compose deployment. Python 3.10+."""
import argparse
import ipaddress
import json
from pathlib import Path
import re
import ssl
import subprocess
import sys


class Rejected(Exception):
    """Only fixed, non-sensitive messages may be exposed to the operator."""


def require(condition, message):
    if not condition:
        raise Rejected(message)


def compose(directory):
    result = subprocess.run(
        ["docker", "compose", "--profile", "tools", "config", "--format", "json"],
        cwd=directory, stdin=subprocess.DEVNULL, capture_output=True, timeout=30, check=False)
    require(result.returncode == 0, "Compose 配置解析失败，请检查本地 .env 和 Compose 插件。")
    return json.loads(result.stdout)


def tls(cert, key, host):
    # No sockets. Trust the supplied leaf only for this handshake, so the
    # terminal trust store must still be checked separately on site.
    server = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    server.load_cert_chain(cert, key, password=lambda: b"")
    client = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    client.hostname_checks_common_name = False
    client.verify_flags |= ssl.VERIFY_X509_PARTIAL_CHAIN
    client.load_verify_locations(cafile=str(cert))
    incoming, outgoing = ssl.MemoryBIO(), ssl.MemoryBIO()
    peers = (client.wrap_bio(incoming, outgoing, server_hostname=host),
             server.wrap_bio(outgoing, incoming, server_side=True))
    for _ in range(12):
        complete = True
        for peer in peers:
            try:
                peer.do_handshake()
            except ssl.SSLWantReadError:
                complete = False
        if complete:
            return
    raise Rejected("本地 TLS 校验未完成。")


def credentials(config, services, host):
    for name, wanted in {
        "server": {"app_db_password"}, "admin": {"app_db_password"},
        "db": {"db_admin_password", "app_db_password"}, "caddy": {"tls_cert", "tls_key"}
    }.items():
        mounts = services[name]["secrets"]
        require({s["source"] for s in mounts} == wanted and len(mounts) == len(wanted)
                and all(s.get("target", s["source"]) in (s["source"], "/run/secrets/"+s["source"])
                        for s in mounts), "请核对各容器的 secret 挂载及权限分离。")
    paths = {}
    for name in ("app_db_password", "db_admin_password", "tls_cert", "tls_key"):
        file = Path(config["secrets"][name]["file"])
        require(file.is_absolute() and file.is_file() and 0 < file.stat().st_size <= 2**20,
                "请核对 secret 文件路径、大小和可读性。")
        require(not any(file.samefile(other) for other in paths.values()), "secret 文件不得共用。")
        paths[name] = file

    def password(name):
        value = paths[name].read_bytes().decode("utf-8").rstrip("\n")
        require(value and value == value.strip() and value.isprintable(), "密码须为单行，检查空白和 CRLF。")
        return value

    app, admin = password("app_db_password"), password("db_admin_password")
    require(len(app) >= 24 and admin != app, "应用数据库密码至少 24 字符，且与 DBA 密码不同。")
    tls(paths["tls_cert"], paths["tls_key"], host)


LAN = tuple(map(ipaddress.ip_network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16",
                                     "fc00::/7", "127.0.0.0/8", "::1/128")))


def local(network):
    return any(network.version == base.version and network.subnet_of(base) for base in LAN)


def check(config, proxy_port=None):
    services = config["services"]
    require(set(services) == {"server", "admin", "db", "caddy"}, "服务清单异常，请包含 tools 配置。")
    for service, component in (("server", "server"), ("caddy", "studio")):
        image = services[service]["image"]
        require(re.fullmatch(r"[a-z0-9.-]+(?::\d+)?/(?:[\w.-]+/)*classwidget-" + component
                             + r"(?::[\w.-]+)?@sha256:[a-f0-9]{64}", image)
                and not image.startswith("example.invalid"), "请使用构建脚本输出的双镜像 pinned 引用。")
    require(services["admin"]["image"] == services["server"]["image"]
            and services["server"]["image"].split("@")[-1] != services["caddy"]["image"].split("@")[-1],
            "迁移镜像必须与服务一致，Studio 与服务摘要须不同。")
    require(config["networks"]["backend"].get("internal") is True
            and set(services["db"]["networks"]) == {"backend"}
            and all(not entry.get("network_mode") and (name == "caddy" or not entry.get("ports"))
                    for name, entry in services.items()), "仅允许 Caddy 发布端口，数据库须在内部网络。")
    edge = services["caddy"]
    ports = edge["ports"]
    require(len(ports) == 1 and ports[0]["target"] == 443 and ports[0]["protocol"] == "tcp",
            "Caddy 仅应发布一个 HTTPS 端口。")
    published = int(ports[0]["published"])
    external = published if proxy_port is None else proxy_port
    require(all(0 < n <= 65535 for n in (published, external)), "HTTPS 端口超出范围。")
    address = ipaddress.ip_address(ports[0]["host_ip"])
    require(local(ipaddress.ip_network(address)), "入口须绑定具体局域网地址或本机代理地址。")
    env = edge["environment"]
    ranges = env["CW_LAN_CIDRS"].split()
    require(ranges and all(local(ipaddress.ip_network(s)) for s in ranges), "请限制到明确的校内网段。")
    host = env["CW_HOST"]
    require(len(host) <= 253 and "." in host and not host.endswith((".example", ".invalid", ".test"))
            and all(re.fullmatch("[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in host.split(".")),
            "请将 CW_HOST 设置为实际小写域名。")
    origin = "https://" + host + ("" if external == 443 else ":" + str(external))
    db = services["db"]["environment"]
    require(re.fullmatch(r"[A-Za-z0-9_]{1,63}", db["CW_DB_NAME"])
            and db["POSTGRES_PASSWORD_FILE"] == "/run/secrets/db_admin_password"
            and "POSTGRES_PASSWORD" not in db, "请核对数据库名称和 DBA 密码挂载。")
    school = services["server"]["environment"]["CW_SCHOOL_ID"]
    require(school != "school-example" and re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9._~-]{0,127}", school),
            "请设置有效的学校 ID。")
    for name in ("server", "admin"):
        app = services[name]["environment"]
        require(app["CW_ORIGIN"] == origin, "CW_PUBLIC_ORIGIN 须与浏览器使用的 HTTPS 源一致。")
        require(app["CW_SCHOOL_ID"] == school and app["CW_DB_NAME"] == db["CW_DB_NAME"]
                and app["CW_DB_HOST"] == "db" and app["CW_DB_PORT"] == "5432"
                and app["CW_PORT"] == "4100" and app["CW_DB_USER"] == "classwidget_app"
                and app["CW_DB_PASSWORD_FILE"] == "/run/secrets/app_db_password"
                and "CW_DB_PASSWORD" not in app, "服务、迁移工具和数据库配置不一致。")
    credentials(config, services, host)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--proxy-port", type=int, help="上游反向代理对浏览器提供的 HTTPS 端口")
    args = parser.parse_args()
    try:
        require(sys.version_info >= (3, 10), "需要 Python 3.10 或更高版本。")
        check(compose(Path(__file__).resolve().parent), args.proxy_port)
    except Rejected as exc:
        print("预检失败。", exc, file=sys.stderr)
    except ssl.SSLError:
        print("预检失败。请检查证书、密钥配对、有效期和域名。", file=sys.stderr)
    except Exception:
        # Never print raw Compose diagnostics, parsed fields or paths.
        print("预检失败。请核对 Docker Compose、配置字段、地址格式与文件读取权限。", file=sys.stderr)
    else:
        print("本机静态预检通过。仍需现场验证证书信任、入口限制、镜像与服务可用性。")
        return 0
    return 1


if __name__ == "__main__":
    sys.exit(main())
