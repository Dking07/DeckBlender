'use strict';

const http = require('http');
const { MAX_RESPONSE_BYTES, TOKEN_HEADER } = require('./constants');

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'EHOSTUNREACH',
  'ENOTFOUND',
  'EPIPE'
]);

class BlenderClientError extends Error {
  constructor(code, message, statusCode = null) {
    super(message);
    this.name = 'BlenderClientError';
    this.code = code;
    this.statusCode = statusCode;
  }
}

function formatEndpoint(host, port) {
  const displayHost = host.includes(':') ? `[${host}]` : host;
  return `${displayHost}:${port}`;
}

function parseJsonBody(rawBody) {
  if (!rawBody) {
    return null;
  }
  try {
    return JSON.parse(rawBody);
  } catch (_err) {
    return null;
  }
}

function request(config, method, path, bodyObj) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (err, value) => {
      if (settled) {
        return;
      }
      settled = true;
      if (err) {
        reject(err);
      } else {
        resolve(value);
      }
    };

    const headers = {
      Accept: 'application/json'
    };

    if (config.token) {
      headers[TOKEN_HEADER] = config.token;
    }

    let payload = null;
    if (bodyObj !== undefined) {
      payload = JSON.stringify(bodyObj);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const endpoint = formatEndpoint(config.host, config.port);
    const req = http.request(
      {
        hostname: config.host,
        port: config.port,
        path,
        method,
        headers
      },
      (res) => {
        const chunks = [];
        let totalBytes = 0;

        res.on('data', (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            req.destroy();
            finish(
              new BlenderClientError(
                'RESPONSE_TOO_LARGE',
                `Blender bridge response exceeded ${MAX_RESPONSE_BYTES} bytes.`
              )
            );
            return;
          }
          chunks.push(chunk);
        });

        res.on('error', () => {
          finish(
            new BlenderClientError(
              'CONNECTION_FAILED',
              `Lost connection to Blender bridge at ${endpoint}.`
            )
          );
        });

        res.on('end', () => {
          const rawBody = Buffer.concat(chunks).toString('utf8');
          const parsed = parseJsonBody(rawBody);
          const statusCode = res.statusCode || 0;

          if (statusCode >= 200 && statusCode < 300) {
            if (!parsed || typeof parsed !== 'object') {
              finish(
                new BlenderClientError(
                  'INVALID_RESPONSE',
                  'Blender bridge returned an invalid JSON response.',
                  statusCode
                )
              );
              return;
            }
            finish(null, parsed);
            return;
          }

          const serverMessage =
            parsed && typeof parsed.error === 'string' && parsed.error.trim()
              ? parsed.error.trim()
              : `Unexpected HTTP status ${statusCode} from Blender bridge.`;
          finish(new BlenderClientError('HTTP_ERROR', serverMessage, statusCode));
        });
      }
    );

    req.setTimeout(config.timeoutMs, () => {
      req.destroy();
      finish(
        new BlenderClientError(
          'TIMEOUT',
          `Timed out after ${config.timeoutMs} ms waiting for Blender bridge at ${endpoint}.`
        )
      );
    });

    req.on('error', (err) => {
      if (err && CONNECTION_ERROR_CODES.has(err.code)) {
        finish(
          new BlenderClientError(
            'CONNECTION_FAILED',
            `Blender is not reachable at ${endpoint}. Ensure Blender is running and DeckBlender Bridge is enabled.`
          )
        );
        return;
      }
      finish(
        new BlenderClientError(
          'NETWORK_ERROR',
          `Failed to contact Blender bridge at ${endpoint}.`
        )
      );
    });

    if (payload !== null) {
      req.write(payload);
    }
    req.end();
  });
}

function healthCheck(config) {
  return request(config, 'GET', '/health');
}

function executeOperator(config, payload) {
  return request(config, 'POST', '/execute', payload);
}

module.exports = {
  BlenderClientError,
  healthCheck,
  executeOperator
};
