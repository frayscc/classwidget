// Explicit, same-origin GETs only. No login, redirects, asset execution or cookie jar.
import { createHash, randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { checkServerIdentity } from 'node:tls';
import { parseArgs } from 'node:util';

const help = `用法
  node deploy/pilot-check.mjs --origin https://学校域名 [--ca 证书路径] [--loopback-port 端口]
                            [--auth-boundary [--session-stdin]]

必须显式指定 HTTPS 源。默认只检查 Studio 首页及同源 JS 和 CSS，不访问 API。
--ca               使用指定 CA 文件，仍验证证书、主机名和有效期。
--loopback-port    仅连接 127.0.0.1 的指定端口，保留原域名、Host、Origin 和 TLS 校验。
--auth-boundary    额外检查匿名 /me 和 WSS 握手拒绝。服务端可生成审计记录。
--session-stdin    配合 --auth-boundary 从管道读取已有的试运行教师 cw_session 值，
                   验证已登录 /me 和成功的 WSS 握手。不会登录、订阅或发送业务数据。
不要在命令行中传入凭据。仅对获授权的试运行环境执行。`;

class CheckError extends Error {}
function requireOk(ok, message) {
  if (!ok) throw new CheckError(message);
}

function options() {
  const { values } = parseArgs({ options: {
    origin: { type:'string' }, ca: { type:'string' }, 'loopback-port': { type:'string' },
    'auth-boundary': { type:'boolean' }, 'session-stdin': { type:'boolean' }, help: { type:'boolean' },
  }});
  if (values.help) return;
  const raw = values.origin ?? '';
  requireOk(/^https:\/\/[^\s\/\\@?#]+\/?$/.test(raw), '请指定不含凭据、路径和查询参数的 HTTPS 源。');
  const url = new URL(raw);
  const loopback = values['loopback-port'];
  requireOk(loopback === undefined || (/^[1-9]\d{0,4}$/.test(loopback) && Number(loopback) <= 65535),
    '回环端口须为 1 至 65535。');
  requireOk(!values['session-stdin'] || (values['auth-boundary'] && !process.stdin.isTTY),
    '会话验证需启用 --auth-boundary 并通过管道输入。');
  return { url, loopback, caPath: values.ca, auth: values['auth-boundary'], session: values['session-stdin'] };
}

async function sessionCookie() {
  let value = '';
  for await (const part of process.stdin) {
    value += part;
    requireOk(value.length <= 128, '会话输入过长。');
  }
  const token = value.trim().replace(/^cw_session=/, '');
  requireOk(/^[a-zA-Z0-9_-]{32}$/.test(token), '请通过管道提供有效的试运行会话。');
  return 'cw_session=' + token;
}

function probe(config, ca) {
  const { url, loopback } = config;
  const name = url.hostname.replace(/^\[|\]$/g, '');
  const ip = isIP(name);
  return (path, { cookie, websocket = false } = {}) => new Promise((resolve, reject) => {
    const headers = { Host:url.host, Origin:url.origin, 'Accept-Encoding':'identity' };
    if (cookie) headers.Cookie = cookie;
    const key = randomBytes(16).toString('base64');
    if (websocket) Object.assign(headers, {
      Connection:'Upgrade', Upgrade:'websocket', 'Sec-WebSocket-Key':key,
      'Sec-WebSocket-Protocol':'classwidget.v1', 'Sec-WebSocket-Version':'13',
    });
    const req = request({
      host: loopback ? '127.0.0.1' : name, port: loopback ?? (url.port || 443),
      servername: ip ? '' : name, headers, method:'GET', path, ca, rejectUnauthorized:true,
      agent:false, signal:AbortSignal.timeout(8000),
      // For literal IP origins the tunnel endpoint may differ from the certificate SAN.
      checkServerIdentity: (_, cert) => checkServerIdentity(name, cert),
    });
    req.once('response', async res => {
      try {
        const chunks = [];
        let length = 0;
        for await (const chunk of res) {
          length += chunk.length;
          requireOk(length <= 4 * 1024 * 1024, '响应过大。');
          chunks.push(chunk);
        }
        resolve({ status:res.statusCode, headers:res.headers, body:Buffer.concat(chunks).toString('utf8') });
      } catch (error) { reject(error); }
    });
    req.once('upgrade', (res, socket) => {
      socket.destroy();
      const expected = createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
      const valid = websocket && res.statusCode === 101 && res.headers.upgrade?.toLowerCase() === 'websocket'
        && res.headers['sec-websocket-accept'] === expected
        && res.headers['sec-websocket-protocol'] === 'classwidget.v1';
      if (valid) resolve({ status:101 });
      else reject(new CheckError('WSS 握手响应错误。'));
    });
    req.once('error', reject);
    req.end();
  });
}

async function main() {
  const config = options();
  if (!config) return console.log(help);
  const get = probe(config, config.caPath === undefined ? undefined : await readFile(config.caPath));
  const home = await get('/');
  requireOk(home.status === 200 && /^text\/html\b/i.test(home.headers['content-type'])
    && /<title>ClassWidget Studio\b/.test(home.body), '未取得 Studio 首页，请检查域名、访问限制和部署版本。');
  for (const [label, pattern, mime] of [
    ['JS', /<script\b[^>]*\bsrc="(\/assets\/[\w.-]+\.js)"/i, /^(?:text|application)\/javascript\b/i],
    ['CSS', /<link\b[^>]*\bhref="(\/assets\/[\w.-]+\.css)"/i, /^text\/css\b/i],
  ]) {
    const path = home.body.match(pattern)?.[1];
    requireOk(path, '缺少同源 Studio ' + label + ' 入口。');
    const asset = await get(path);
    requireOk(asset.status === 200 && mime.test(asset.headers['content-type']) && asset.body.trim(),
      'Studio ' + label + ' 资源缺失或类型错误。');
  }
  console.log('通过 HTTPS、Studio 首页及同源 JS 和 CSS 检查。');
  if (!config.auth) return;
  const me = await get('/api/v1/me');
  requireOk(me.status === 401 && /^application\/json\b/i.test(me.headers['content-type'])
    && JSON.parse(me.body)?.code === 'SESSION_EXPIRED', '匿名身份检查未返回预期的 401。');
  const denied = await get('/api/v1/events', { websocket:true });
  requireOk(denied.status === 403, '匿名 WSS 握手未返回预期的 403。');
  console.log('匿名 /me 和 WSS 均拒绝访问。');
  if (!config.session) return;
  const cookie = await sessionCookie();
  const profile = await get('/api/v1/me', { cookie });
  requireOk(profile.status === 200 && /^application\/json\b/i.test(profile.headers['content-type'])
    && typeof JSON.parse(profile.body)?.teacherId === 'string', '教师会话验证失败。');
  const connected = await get('/api/v1/events', { cookie, websocket:true });
  requireOk(connected.status === 101, '已登录 WSS 握手失败。');
  console.log('已验证试运行教师会话及 classwidget.v1 WSS 握手。');
}

main().catch(error => {
  // Keep response bodies, URL parameters, session data and local paths off the console.
  const message = error instanceof CheckError ? error.message
    : error?.code?.startsWith?.('ERR_PARSE_ARGS') ? '参数无效，请查看 --help。'
      : '请检查地址、证书、连接及服务响应。';
  console.error('检查失败。' + message);
  process.exitCode = 1;
});
