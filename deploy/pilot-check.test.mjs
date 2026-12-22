import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:https';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';

const executable = fileURLToPath(new URL('pilot-check.mjs', import.meta.url));
const token = randomBytes(24).toString('base64url');
const marker = 'do-not-print-response';
const origin = 'https://campus.test:7443';
const home = '<title>ClassWidget Studio · 值日管理</title><script src="/assets/app.js"></script>'
  + '<link rel="stylesheet" href="/assets/app.css">';
const calls = [];
let dir, ca, key, site, port, mode;

before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'cw-pilot-test-'));
  ca = join(dir, 'test.pem');
  key = join(dir, 'test.key');
  const gitOpenSSL = 'C:/Program Files/Git/usr/bin/openssl.exe';
  execFileSync(process.platform === 'win32' && existsSync(gitOpenSSL) ? gitOpenSSL : 'openssl',
    ['req', '-x509', '-nodes', '-newkey', 'rsa:2048', '-days', '1', '-subj', '/CN=campus.test',
      '-addext', 'subjectAltName=DNS:campus.test', '-keyout', key, '-out', ca], { stdio:'pipe', windowsHide:true });
  site = createServer({ cert:await readFile(ca), key:await readFile(key) });
  function record(req) {
    assert.equal(req.method, 'GET');
    assert.equal(req.headers.host, 'campus.test:7443');
    assert.equal(req.headers.origin, origin);
    assert.equal(req.socket.servername, 'campus.test');
    assert.equal(req.headers.authorization, undefined);
    if (req.headers.cookie) assert(req.headers.cookie === 'cw_session=' + token);
    calls.push((req.headers.cookie ? 'teacher ' : '') + req.url);
  }
  site.on('request', (req, res) => {
    record(req);
    const reply = (status, type, body) => res.writeHead(status, { 'Content-Type':type }).end(body);
    if (req.url === '/') {
      res.setHeader('Set-Cookie', 'cw_session=not-forwarded');
      return reply(200, 'text/html', mode === 'external' ? home.replace('/assets/app.js', '//elsewhere.test/assets/app.js') : home);
    }
    if (req.url === '/assets/app.js') {
      if (mode === 'redirect') return res.writeHead(302, { Location:'/wrong' }).end(marker);
      return reply(200, mode === 'fallback' ? 'text/html' : 'text/javascript', marker);
    }
    if (req.url === '/assets/app.css') return reply(200, 'text/css', 'body {}');
    if (req.url === '/api/v1/me') {
      if (req.headers.cookie || mode === 'public') return reply(200, 'application/json', JSON.stringify({ teacherId:marker }));
      return reply(401, 'application/json', '{"code":"SESSION_EXPIRED"}');
    }
    reply(404, 'text/plain', marker);
  });
  site.on('upgrade', (req, socket) => {
    record(req);
    assert.equal(req.url, '/api/v1/events');
    assert.equal(req.headers['sec-websocket-protocol'], 'classwidget.v1');
    if (!req.headers.cookie && mode !== 'publicSocket') {
      return socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    }
    const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n'
      + 'Sec-WebSocket-Protocol: classwidget.v1\r\nSec-WebSocket-Accept: '
      + (mode === 'badHandshake' ? marker : accept) + '\r\n\r\n');
  });
  site.listen(0, '127.0.0.1');
  await once(site, 'listening');
  port = String(site.address().port);
});

after(async () => {
  if (site?.listening) {
    site.close();
    await once(site, 'close');
  }
  if (dir) {
    for (const file of [key, ca]) await rm(file, { force:true });
    await rmdir(dir);
  }
});

const args = () => ['--origin', origin, '--ca', ca, '--loopback-port', port];
const staticCalls = ['/', '/assets/app.js', '/assets/app.css'];
const anonymous = [...staticCalls, '/api/v1/me', '/api/v1/events'];
async function run(params, expected, behavior = '') {
  calls.length = 0;
  mode = behavior;
  const child = spawn(process.execPath, [executable, ...params], { windowsHide:true, timeout:15000 });
  let log = '';
  child.stdout.on('data', part => log += part);
  child.stderr.on('data', part => log += part);
  child.stdin.end(params.includes('--session-stdin') ? token : '');
  const [code] = await once(child, 'close');
  assert(!log.includes(token) && !log.includes(marker) && !log.includes(ca));
  assert.equal(code, expected, log);
}

test('requires an explicit HTTPS origin, validates switches and redacts arguments', async () => {
  await run([], 1);
  await run(['--help'], 0);
  for (const invalid of ['http://127.0.0.1', 'https://' + token + '@127.0.0.1', origin + '/login', origin + '?session=' + token]) {
    await run(['--origin', invalid, '--loopback-port', port], 1);
  }
  await run([...args(), '--session-stdin'], 1);
  await run([...args(), '--unrecognized-' + token], 1);
  assert.deepEqual(calls, []);
});
test('checks only the frontend via loopback while retaining the public origin and SNI', async () => {
  await run(args(), 0);
  assert.deepEqual(calls, staticCalls);
});
test('rejects untrusted and mismatched certificates', async () => {
  await run(['--origin', origin, '--loopback-port', port], 1);
  await run(['--origin', 'https://wrong.test', '--loopback-port', port, '--ca', ca], 1);
  assert.deepEqual(calls, []);
});
test('rejects redirects, external resources and SPA fallback HTML for a script', async () => {
  for (const behavior of ['redirect', 'external', 'fallback']) {
    await run(args(), 1, behavior);
    assert.deepEqual(calls, behavior === 'external' ? ['/'] : ['/', '/assets/app.js']);
  }
});
test('requires API and WSS to deny unauthenticated access', async () => {
  const flags = [...args(), '--auth-boundary'];
  await run(flags, 0);
  assert.deepEqual(calls, anonymous);
  await run(flags, 1, 'public');
  await run(flags, 1, 'publicSocket');
});
test('accepts the expected WSS protocol and validates the server handshake without printing the session', async () => {
  const flags = [...args(), '--auth-boundary', '--session-stdin'];
  await run(flags, 0);
  assert.deepEqual(calls, [...anonymous, 'teacher /api/v1/me', 'teacher /api/v1/events']);
  await run(flags, 1, 'badHandshake');
});
