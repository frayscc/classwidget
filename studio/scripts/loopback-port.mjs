import { once } from 'node:events';
import { randomInt } from 'node:crypto';
import { createServer } from 'node:net';

// Windows may allocate browser-blocked ports on systems with a low dynamic
// range. Bind the mock itself to an unreserved high port and retry collisions.
export async function listenLoopback(server, preferred = 0) {
  for (let attempt = 0; ; attempt++) {
    server.listen((attempt === 0 && preferred) || randomInt(20000, 60000), '127.0.0.1');
    try {
      await once(server, 'listening');
      return server.address().port;
    } catch (error) {
      if (attempt >= 24 || !['EACCES', 'EADDRINUSE'].includes(error.code)) throw error;
    }
  }
}

export async function loopbackPort(preferred = 0) {
  const server = createServer();
  const port = await listenLoopback(server, preferred);
  await new Promise((resolve) => server.close(resolve));
  return port;
}
