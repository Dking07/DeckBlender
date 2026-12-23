'use strict';

const { Extension, InputTypes, Platforms, log } = require('deckboard-kit');
const {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_SPACE_TYPE,
  SPACE_TYPES,
  ICONS,
  ACTIONS
} = require('./src/constants');
const { normalizeConfig, validateExecutePayload } = require('./src/validator');
const blenderClient = require('./src/blenderClient');
const { notify } = require('./src/notifier');

function formatDisplayEndpoint(config) {
  const host = config.host.includes(':') ? `[${config.host}]` : config.host;
  return `${host}:${config.port}`;
}

class DeckBlenderExtension extends Extension {
  constructor(sendData) {
    super();
    this.sendData = typeof sendData === 'function' ? sendData : null;
    this.name = 'DeckBlender';
    this.platforms = [Platforms.windows, Platforms.mac, Platforms.linux];

    this.configs = {
      host: {
        type: 'text',
        name: 'Bridge Host',
        descriptions: 'Loopback address only (127.0.0.1, localhost, or ::1).',
        value: DEFAULT_HOST
      },
      port: {
        type: 'text',
        name: 'Bridge Port',
        descriptions: 'Port configured in the Blender DeckBlender Bridge add-on (1024-65535).',
        value: String(DEFAULT_PORT)
      },
      timeoutMs: {
        type: 'text',
        name: 'Request Timeout (ms)',
        descriptions: 'Request timeout in milliseconds (200-10000).',
        value: String(DEFAULT_TIMEOUT_MS)
      },
      token: {
        type: 'password',
        name: 'Auth Token (Optional)',
        descriptions: 'Optional shared secret matching the Blender add-on preference.',
        value: ''
      }
    };

    this.inputs = [
      {
        label: 'Execute Operator / Keymap',
        value: ACTIONS.EXECUTE_KEYMAP,
        icon: 'cube',
        fontIcon: ICONS.fontAwesomeSolid,
        color: '#E87D0D',
        input: [
          {
            label: 'Operator ID',
            ref: 'operator',
            type: InputTypes.text,
            placeholder: 'e.g. mesh.primitive_cube_add'
          },
          {
            label: 'Space Type (Context)',
            ref: 'spaceType',
            type: InputTypes.select,
            default: DEFAULT_SPACE_TYPE,
            items: SPACE_TYPES
          },
          {
            label: 'Properties (Optional JSON)',
            ref: 'properties',
            type: InputTypes.text,
            placeholder: 'e.g. {"mode":"EDIT"}'
          }
        ]
      },
      {
        label: 'Check Blender Connection',
        value: ACTIONS.CHECK_CONNECTION,
        icon: 'plug',
        fontIcon: ICONS.fontAwesomeSolid,
        color: '#2D6CDF',
        input: []
      }
    ];
  }

  initExtension() {
    log.info('[DeckBlender] Extension initialized.');
  }

  async execute(action, args) {
    try {
      const config = normalizeConfig(this.configs);

      switch (action) {
        case ACTIONS.EXECUTE_KEYMAP: {
          const payload = validateExecutePayload(args);
          const response = await blenderClient.executeOperator(config, payload);
          log.info(
            `[DeckBlender] Executed "${payload.operator}" (${payload.spaceType}) -> ${JSON.stringify(response.result || [])}`
          );
          return { ok: true, response };
        }

        case ACTIONS.CHECK_CONNECTION: {
          const response = await blenderClient.healthCheck(config);
          const version = response.blenderVersion || 'unknown';
          const endpoint = formatDisplayEndpoint(config);
          log.info(
            `[DeckBlender] Connected to Blender ${version} (protocol ${response.protocol || '?'}).`
          );
          notify('DeckBlender', `Connected to Blender ${version} (${endpoint}).`, {
            type: 'info'
          });
          return { ok: true, response };
        }

        default:
          log.warn(`[DeckBlender] Unknown action: "${String(action)}".`);
          return { ok: false, error: `Unknown action: ${String(action)}` };
      }
    } catch (err) {
      const code = err && err.code ? err.code : 'UNKNOWN_ERROR';
      const statusPart = err && err.statusCode ? ` (HTTP ${err.statusCode})` : '';
      const message = err && err.message ? err.message : 'Unexpected DeckBlender error.';
      log.error(`[DeckBlender] [${code}]${statusPart} ${message}`);
      notify('DeckBlender Error', message, { type: 'error' });
      return { ok: false, code, statusCode: err ? err.statusCode || null : null, error: message };
    }
  }
}

module.exports = (sendData) => new DeckBlenderExtension(sendData);
module.exports.DeckBlenderExtension = DeckBlenderExtension;
