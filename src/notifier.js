'use strict';

const MAX_MESSAGE_LENGTH = 300;

function loadElectron() {
  try {
    return require('electron');
  } catch (_err) {
    return null;
  }
}

function truncateMessage(raw) {
  const text = raw === undefined || raw === null ? '' : String(raw).trim();
  if (text.length <= MAX_MESSAGE_LENGTH) {
    return text;
  }
  return `${text.slice(0, MAX_MESSAGE_LENGTH - 3)}...`;
}

function notify(title, body, options = {}, electronModule = loadElectron()) {
  if (!electronModule || typeof electronModule !== 'object') {
    return 'none';
  }

  const safeTitle = String(title || 'DeckBlender');
  const message = truncateMessage(body);
  const type = options.type || 'info';

  const { Notification, dialog } = electronModule;
  const canUseNotification =
    typeof Notification === 'function' &&
    (typeof Notification.isSupported !== 'function' || Notification.isSupported());

  if (canUseNotification) {
    try {
      const toast = new Notification({
        title: safeTitle,
        body: message,
        silent: type === 'info'
      });
      if (typeof toast.show === 'function') {
        toast.show();
        return 'notification';
      }
    } catch (_err) {
      // Fall through to dialog when OS notifications fail at runtime.
    }
  }

  if (dialog && typeof dialog.showMessageBox === 'function') {
    try {
      // Pass options as single argument so both legacy and modern Electron versions accept it.
      const result = dialog.showMessageBox({
        type,
        title: safeTitle,
        message,
        buttons: ['OK']
      });
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
      return 'dialog';
    } catch (_err) {
      return 'none';
    }
  }

  return 'none';
}

module.exports = {
  notify
};
