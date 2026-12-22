'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { BlenderClientError, healthCheck, executeOperator } = require('../src/blenderClient');

function createMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        port: addr.port,
        close: () => new Promise((done) => server.close(done))
      });
    });
  });
}

test('healthCheck and executeOperator succeed and forward optional token header', async () => {
  let receivedToken = null;
  let receivedBody = null;

  const mock = await createMockServer((req, res) => {
    receivedToken = req.headers['x-deckblender-token'] || null;
    if (req.method === 'GET' && req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, blenderVersion: '4.2.0', protocol: 1 }));
      return;
    }
    if (req.method === 'POST' && req.url === '/execute') {
      let raw = '';
      req.on('data', (chunk) => {
        raw += chunk;
      });
      req.on('end', () => {
        receivedBody = JSON.parse(raw);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, operator: receivedBody.operator, result: ['FINISHED'] }));
      });
      return;
    }
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Not found.' }));
  });

  try {
    const config = { host: '127.0.0.1', port: mock.port, timeoutMs: 1000, token: 'my-secret-token' };
    const health = await healthCheck(config);
    assert.equal(health.ok, true);
    assert.equal(health.blenderVersion, '4.2.0');
    assert.equal(receivedToken, 'my-secret-token');

    const execRes = await executeOperator(config, {
      operator: 'mesh.primitive_cube_add',
      spaceType: 'VIEW_3D',
      properties: { size: 2 }
    });
    assert.deepEqual(execRes, {
      ok: true,
      operator: 'mesh.primitive_cube_add',
      result: ['FINISHED']
    });
    assert.deepEqual(receivedBody, {
      operator: 'mesh.primitive_cube_add',
      spaceType: 'VIEW_3D',
      properties: { size: 2 }
    });
  } finally {
    await mock.close();
  }
});

test('executeOperator surfaces server HTTP error status and message without leaking token', async () => {
  const mock = await createMockServer((_req, res) => {
    res.writeHead(401, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: false, error: 'Invalid or missing authentication token.' }));
  });

  try {
    const secret = 'ultra-secret-token-value';
    await assert.rejects(
      () =>
        executeOperator(
          { host: '127.0.0.1', port: mock.port, timeoutMs: 1000, token: secret },
          { operator: 'mesh.primitive_cube_add', spaceType: 'VIEW_3D', properties: {} }
        ),
      (err) => {
        assert.ok(err instanceof BlenderClientError);
        assert.equal(err.code, 'HTTP_ERROR');
        assert.equal(err.statusCode, 401);
        assert.equal(err.message.includes(secret), false);
        return true;
      }
    );
  } finally {
    await mock.close();
  }
});

test('executeOperator enforces request timeout when server stalls', async () => {
  const mock = await createMockServer((_req, _res) => {
    // Intentionally never respond to trigger client timeout.
  });

  try {
    await assert.rejects(
      () =>
        healthCheck({
          host: '127.0.0.1',
          port: mock.port,
          timeoutMs: 250,
          token: ''
        }),
      (err) => {
        assert.ok(err instanceof BlenderClientError);
        assert.equal(err.code, 'TIMEOUT');
        return true;
      }
    );
  } finally {
    await mock.close();
  }
});

test('healthCheck reports CONNECTION_FAILED when Blender is unreachable and recovers when back', async () => {
  // Reserve an ephemeral free port, close it immediately, then fail against it.
  const temp = await createMockServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  const port = temp.port;
  await temp.close();

  const config = { host: '127.0.0.1', port, timeoutMs: 500, token: '' };
  await assert.rejects(
    () => healthCheck(config),
    (err) => {
      assert.ok(err instanceof BlenderClientError);
      assert.equal(err.code, 'CONNECTION_FAILED');
      return true;
    }
  );

  const recovered = http.createServer((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ ok: true, blenderVersion: '4.2.0', protocol: 1 }));
  });
  await new Promise((resolve) => recovered.listen(port, '127.0.0.1', resolve));
  try {
    const res = await healthCheck(config);
    assert.equal(res.ok, true);
  } finally {
    await new Promise((resolve) => recovered.close(resolve));
  }
});
