'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { Extension, log } = require('deckboard-kit');
const notifier = require('../src/notifier');

const notifications = [];
notifier.notify = (title, body, options) => {
  notifications.push({ title, body, options });
  return 'notification';
};

const createExtension = require('../index');

test('extension factory exports a valid Deckboard Extension contract', () => {
  assert.equal(typeof createExtension, 'function');
  const ext = createExtension(() => {});

  assert.ok(ext instanceof Extension);
  assert.equal(ext.name, 'DeckBlender');
  assert.deepEqual(ext.platforms, ['WINDOWS', 'MAC', 'LINUX']);

  assert.ok(ext.configs && typeof ext.configs === 'object' && !Array.isArray(ext.configs));
  assert.equal(ext.configs.host.type, 'text');
  assert.equal(ext.configs.port.type, 'text');
  assert.equal(ext.configs.timeoutMs.type, 'text');
  assert.equal(ext.configs.token.type, 'password');

  assert.equal(ext.selections[0].header, 'DeckBlender');
  const actionValues = ext.selections.slice(1).map((item) => item.value);
  assert.deepEqual(actionValues, ['execute-keymap', 'check-connection']);
});

test('extension executes actions, handles validation errors, and never leaks tokens in logs', async () => {
  const logged = [];
  const origConsole = log.transports.console;
  const origFileLevel = log.transports.file.level;
  log.transports.console = (msg) => logged.push((msg && Array.isArray(msg.data) ? msg.data : [msg]).join(' '));
  log.transports.file.level = false;

  const server = http.createServer((req, res) => {
    if (req.url === '/health') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true, blenderVersion: '4.2.0', protocol: 1 }));
      return;
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
    });
    req.on('end', () => {
      const parsed = JSON.parse(body || '{}');
      if (parsed.operator === 'screen.animation_play') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, operator: parsed.operator, result: ['FINISHED'] }));
        return;
      }
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: false, error: 'Invalid or missing authentication token.' }));
    });
  });

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    notifications.length = 0;
    const ext = createExtension();
    const port = server.address().port;
    const secret = 'super-secret-deckblender-token';
    ext.configs.port.value = String(port);
    ext.configs.token.value = secret;

    const ping = await ext.execute('check-connection', {});
    assert.equal(ping.ok, true);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].options.type, 'info');
    assert.ok(notifications[0].body.includes('4.2.0'));

    const okExec = await ext.execute('execute-keymap', {
      operator: 'screen.animation_play',
      spaceType: 'VIEW_3D',
      properties: ''
    });
    assert.equal(okExec.ok, true);
    assert.equal(notifications.length, 1, 'Successful operator execution must stay silent');

    const invalid = await ext.execute('execute-keymap', { operator: 'os.system("x")' });
    assert.equal(invalid.ok, false);
    assert.equal(invalid.code, 'VALIDATION_ERROR');
    assert.equal(notifications.length, 2);
    assert.equal(notifications[1].options.type, 'error');

    const authFail = await ext.execute('execute-keymap', {
      operator: 'mesh.primitive_cube_add',
      spaceType: 'VIEW_3D',
      properties: ''
    });
    assert.equal(authFail.ok, false);
    assert.equal(authFail.code, 'HTTP_ERROR');
    assert.equal(authFail.statusCode, 401);
    assert.equal(notifications.length, 3);
    assert.equal(notifications[2].options.type, 'error');

    const unknown = await ext.execute('does-not-exist', {});
    assert.equal(unknown.ok, false);

    assert.ok(logged.length >= 4, 'Expected extension actions to emit log entries');
    assert.equal(
      logged.some((entry) => entry.includes(secret)),
      false,
      'Token must never appear in logs'
    );
    assert.equal(
      notifications.some((entry) => entry.body.includes(secret)),
      false,
      'Token must never appear in notifications'
    );
  } finally {
    log.transports.console = origConsole;
    log.transports.file.level = origFileLevel;
    await new Promise((resolve) => server.close(resolve));
  }
});
