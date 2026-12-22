'use strict';

const {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_SPACE_TYPE,
  MIN_PORT,
  MAX_PORT,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_TOKEN_LENGTH,
  MAX_PROPERTIES_STRING_LENGTH,
  MAX_PROPERTY_STRING_LENGTH,
  MAX_PROPERTY_ARRAY_LENGTH,
  ALLOWED_LOOPBACK_HOSTS,
  FORBIDDEN_PROPERTY_KEYS,
  OPERATOR_REGEX,
  PROPERTY_KEY_REGEX,
  ALLOWED_SPACE_TYPES
} = require('./constants');

class ValidationError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ValidationError';
    this.code = 'VALIDATION_ERROR';
  }
}

function getConfigValue(configs, key) {
  if (!configs || typeof configs !== 'object') {
    return undefined;
  }
  const entry = configs[key];
  if (entry && typeof entry === 'object' && 'value' in entry) {
    return entry.value;
  }
  return entry;
}

function parseStrictInteger(raw, defaultValue, min, max, fieldName) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return defaultValue;
  }
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) {
    throw new ValidationError(`Invalid ${fieldName}: expected an integer between ${min} and ${max}.`);
  }
  const parsed = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(parsed) || parsed < min || parsed > max) {
    throw new ValidationError(`Invalid ${fieldName}: expected an integer between ${min} and ${max}.`);
  }
  return parsed;
}

function normalizeHost(rawHost) {
  if (rawHost === undefined || rawHost === null || String(rawHost).trim() === '') {
    return DEFAULT_HOST;
  }
  let host = String(rawHost).trim().toLowerCase();
  if (host.startsWith('[') && host.endsWith(']')) {
    host = host.slice(1, -1);
  }
  if (!ALLOWED_LOOPBACK_HOSTS.has(host)) {
    throw new ValidationError(
      'Invalid host: only loopback addresses (127.0.0.1, localhost, ::1) are allowed.'
    );
  }
  return host;
}

function normalizeToken(rawToken) {
  if (rawToken === undefined || rawToken === null) {
    return '';
  }
  if (typeof rawToken !== 'string') {
    throw new ValidationError('Invalid token: expected a string.');
  }
  const token = rawToken.trim();
  if (token.length > MAX_TOKEN_LENGTH) {
    throw new ValidationError(`Invalid token: maximum length is ${MAX_TOKEN_LENGTH} characters.`);
  }
  if (/[\r\n]/.test(token)) {
    throw new ValidationError('Invalid token: control characters are not allowed.');
  }
  return token;
}

function normalizeConfig(configs) {
  const host = normalizeHost(getConfigValue(configs, 'host'));
  const port = parseStrictInteger(
    getConfigValue(configs, 'port'),
    DEFAULT_PORT,
    MIN_PORT,
    MAX_PORT,
    'port'
  );
  const timeoutMs = parseStrictInteger(
    getConfigValue(configs, 'timeoutMs'),
    DEFAULT_TIMEOUT_MS,
    MIN_TIMEOUT_MS,
    MAX_TIMEOUT_MS,
    'timeoutMs'
  );
  const token = normalizeToken(getConfigValue(configs, 'token'));

  return { host, port, timeoutMs, token };
}

function validateOperator(rawOperator) {
  if (typeof rawOperator !== 'string') {
    throw new ValidationError('Invalid operator: expected a non-empty string (e.g. mesh.primitive_cube_add).');
  }
  const operator = rawOperator.trim();
  if (!OPERATOR_REGEX.test(operator)) {
    throw new ValidationError(
      'Invalid operator format: expected lowercase "<category>.<name>" using letters, digits, or underscores.'
    );
  }
  return operator;
}

function validateSpaceType(rawSpaceType) {
  if (rawSpaceType === undefined || rawSpaceType === null || String(rawSpaceType).trim() === '') {
    return DEFAULT_SPACE_TYPE;
  }
  if (typeof rawSpaceType !== 'string') {
    throw new ValidationError('Invalid spaceType: expected a string.');
  }
  const spaceType = rawSpaceType.trim().toUpperCase();
  if (!ALLOWED_SPACE_TYPES.has(spaceType)) {
    throw new ValidationError(`Unsupported spaceType "${spaceType}".`);
  }
  return spaceType;
}

function validatePrimitive(value, key) {
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string') {
    if (value.length > MAX_PROPERTY_STRING_LENGTH) {
      throw new ValidationError(
        `Invalid property "${key}": string exceeds ${MAX_PROPERTY_STRING_LENGTH} characters.`
      );
    }
    return value;
  }
  throw new ValidationError(
    `Invalid property "${key}": only booleans, finite numbers, strings, or flat arrays of primitives are allowed.`
  );
}

function validateProperties(rawProperties) {
  if (rawProperties === undefined || rawProperties === null) {
    return {};
  }

  let parsed = rawProperties;
  if (typeof rawProperties === 'string') {
    const trimmed = rawProperties.trim();
    if (trimmed === '') {
      return {};
    }
    if (trimmed.length > MAX_PROPERTIES_STRING_LENGTH) {
      throw new ValidationError(
        `Invalid properties: JSON string exceeds ${MAX_PROPERTIES_STRING_LENGTH} characters.`
      );
    }
    try {
      parsed = JSON.parse(trimmed);
    } catch (_err) {
      throw new ValidationError('Invalid properties: must be valid JSON object syntax.');
    }
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new ValidationError('Invalid properties: expected a JSON object.');
  }

  const sanitized = {};
  for (const key of Object.keys(parsed)) {
    if (!PROPERTY_KEY_REGEX.test(key) || FORBIDDEN_PROPERTY_KEYS.has(key)) {
      throw new ValidationError(`Invalid property key "${key}".`);
    }
    const value = parsed[key];
    if (Array.isArray(value)) {
      if (value.length > MAX_PROPERTY_ARRAY_LENGTH) {
        throw new ValidationError(
          `Invalid property "${key}": array exceeds ${MAX_PROPERTY_ARRAY_LENGTH} items.`
        );
      }
      sanitized[key] = value.map((item) => validatePrimitive(item, key));
    } else {
      sanitized[key] = validatePrimitive(value, key);
    }
  }

  return sanitized;
}

function validateExecutePayload(args) {
  if (!args || typeof args !== 'object') {
    throw new ValidationError('Missing action arguments.');
  }
  const operator = validateOperator(args.operator);
  const spaceType = validateSpaceType(args.spaceType);
  const properties = validateProperties(args.properties);
  return { operator, spaceType, properties };
}

module.exports = {
  ValidationError,
  normalizeConfig,
  validateOperator,
  validateSpaceType,
  validateProperties,
  validateExecutePayload
};
