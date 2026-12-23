'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { notify } = require('../src/notifier');

test('notify prefers Electron Notification when supported and avoids dialog', () => {
  const shown = [];
  let dialogCalled = false;

  class FakeNotification {
    constructor(opts) {
      this.opts = opts;
    }
    static isSupported() {
      return true;
    }
    show() {
      shown.push(this.opts);
    }
  }

  const channel = notify(
    'DeckBlender',
    'Connected to Blender 4.2.0 (127.0.0.1:5055).',
    { type: 'info' },
    {
      Notification: FakeNotification,
      dialog: {
        showMessageBox() {
          dialogCalled = true;
        }
      }
    }
  );

  assert.equal(channel, 'notification');
  assert.equal(dialogCalled, false);
  assert.deepEqual(shown, [
    {
      title: 'DeckBlender',
      body: 'Connected to Blender 4.2.0 (127.0.0.1:5055).',
      silent: true
    }
  ]);
});

test('notify falls back to dialog.showMessageBox when Notification is unsupported', () => {
  const dialogs = [];

  class UnsupportedNotification {
    static isSupported() {
      return false;
    }
    show() {
      throw new Error('should not be called');
    }
  }

  const channel = notify(
    'DeckBlender Error',
    'Connection failed.',
    { type: 'error' },
    {
      Notification: UnsupportedNotification,
      dialog: {
        showMessageBox(opts) {
          dialogs.push(opts);
          return Promise.resolve({ response: 0 });
        }
      }
    }
  );

  assert.equal(channel, 'dialog');
  assert.deepEqual(dialogs, [
    {
      type: 'error',
      title: 'DeckBlender Error',
      message: 'Connection failed.',
      buttons: ['OK']
    }
  ]);
});

test('notify falls back to dialog when Notification.show throws', () => {
  let dialogCalls = 0;

  class BrokenNotification {
    static isSupported() {
      return true;
    }
    show() {
      throw new Error('toast daemon unavailable');
    }
  }

  const channel = notify(
    'DeckBlender',
    'Connected.',
    { type: 'info' },
    {
      Notification: BrokenNotification,
      dialog: {
        showMessageBox() {
          dialogCalls += 1;
        }
      }
    }
  );

  assert.equal(channel, 'dialog');
  assert.equal(dialogCalls, 1);
});

test('notify returns none cleanly when electron is unavailable and truncates long text', () => {
  assert.equal(notify('DeckBlender', 'hello', { type: 'info' }, null), 'none');

  let capturedBody = '';
  class CapturingNotification {
    constructor(opts) {
      capturedBody = opts.body;
    }
    static isSupported() {
      return true;
    }
    show() {}
  }

  const longText = 'x'.repeat(500);
  notify('DeckBlender', longText, { type: 'error' }, { Notification: CapturingNotification });
  assert.equal(capturedBody.length, 300);
  assert.equal(capturedBody.endsWith('...'), true);
});
