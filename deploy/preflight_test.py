"""Only generated data and a private copy of compose.yaml are used."""
from contextlib import redirect_stderr
from copy import deepcopy
import io
import os
from pathlib import Path
import secrets
import shutil
import ssl
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import preflight


class Preflight(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(temp.cleanup)
        folder = Path(temp.name)
        source = Path(__file__).resolve().parent
        shutil.copy(source / "compose.yaml", folder)
        cls.app = folder / "app"
        cls.admin = folder / "admin"
        cls.app.write_text(secrets.token_hex(20))
        cls.admin.write_text(secrets.token_hex(20))
        openssl = shutil.which("openssl") or r"C:\Program Files\Git\usr\bin\openssl.exe"
        for i in (1, 2):
            subprocess.run([openssl, "req", "-new", "-newkey", "rsa:2048", "-nodes", "-x509",
                            "-days", "1", "-keyout", f"key{i}", "-out", f"cert{i}",
                            "-subj", "/CN=school.lan", "-addext", "subjectAltName=DNS:school.lan"],
                           cwd=folder, capture_output=True, check=True)
        (folder / ".env").write_text(
            "SERVER_IMAGE=cache.lan:5000/classwidget-server:abc@sha256:" + "1"*64 + "\n"
            "STUDIO_IMAGE=cache.lan:5000/classwidget-studio:abc@sha256:" + "2"*64 + "\n"
            "CW_SCHOOL_ID=fixture\nCW_HOST=school.lan\nCW_EDGE_BIND=10.2.3.4\n"
            "CW_LAN_CIDRS=10.2.0.0/16\nCW_DB_ADMIN_PASSWORD_PATH=./admin\n"
            "CW_APP_DB_PASSWORD_PATH=./app\nCW_TLS_CERT_PATH=./cert1\nCW_TLS_KEY_PATH=./key1\n")
        env = {k: v for k, v in os.environ.items() if not k.upper().startswith(
            ("CW_", "COMPOSE_", "DOCKER_", "SERVER_IMAGE", "STUDIO_IMAGE", "POSTGRES_IMAGE"))}
        env["DOCKER_HOST"] = "tcp://127.0.0.1:1"
        with patch.dict(os.environ, env, clear=True):
            cls.config = preflight.compose(folder)

    def test_direct_and_proxy(self):
        preflight.check(self.config)
        config = deepcopy(self.config)
        config["services"]["caddy"]["ports"][0]["published"] = "8443"
        with self.assertRaises(preflight.Rejected):
            preflight.check(config)
        preflight.check(config, 443)
        for service in ("server", "admin"):
            config["services"][service]["environment"]["CW_ORIGIN"] = "https://school.lan:8443"
        preflight.check(config)

    def test_rejections(self):
        for path, value in [
            ("server/image", "cache.lan:5000/classwidget-server:latest"),
            ("caddy/image", "caddy:2.10-alpine"),
            ("admin/image", "other"),
            ("db/ports", [{"published": "5432"}]),
            ("server/environment/CW_DB_PASSWORD", "inline"),
            ("caddy/ports/0/host_ip", "0.0.0.0"),
            ("caddy/environment/CW_HOST", "school.example"),
            ("caddy/environment/CW_LAN_CIDRS", "0.0.0.0/0"),
            ("caddy/environment/CW_LAN_CIDRS", "10.0.0.0/8 ::/0"),
        ]:
            with self.subTest(field=path):
                config = deepcopy(self.config)
                obj = config["services"]
                *parts, last = path.split("/")
                for part in parts:
                    obj = obj[int(part) if part.isdecimal() else part]
                obj[last] = value
                with self.assertRaises(preflight.Rejected):
                    preflight.check(config)

    def test_files(self):
        config = deepcopy(self.config)
        for path in (self.app, self.admin.parent / "missing"):
            config["secrets"]["db_admin_password"]["file"] = str(path)
            with self.assertRaises(preflight.Rejected):
                preflight.check(config)
        with patch.object(Path, "read_bytes", return_value=b"x"*28):
            with self.assertRaises(preflight.Rejected):
                preflight.check(self.config)

    def test_tls(self):
        config = deepcopy(self.config)
        config["secrets"]["tls_key"]["file"] = str(self.admin.parent / "key2")
        with self.assertRaises(ssl.SSLError):
            preflight.check(config)
        with self.assertRaises(ssl.SSLError):
            preflight.tls(self.admin.parent / "cert1", self.admin.parent / "key1", "wrong.lan")

    def test_redaction(self):
        error = io.StringIO()
        failure = subprocess.CompletedProcess([], 1, stdout=b"sensitive", stderr=b"sensitive")
        with patch("sys.argv", ["preflight.py"]), patch("subprocess.run", return_value=failure), redirect_stderr(error):
            self.assertEqual(preflight.main(), 1)
        self.assertNotIn("sensitive", error.getvalue())


if __name__ == "__main__":
    unittest.main()
