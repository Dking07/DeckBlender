'use strict';

const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 5055;
const DEFAULT_TIMEOUT_MS = 2000;
const DEFAULT_SPACE_TYPE = 'VIEW_3D';

const PROTOCOL_VERSION = 1;
const TOKEN_HEADER = 'X-DeckBlender-Token';

const MIN_PORT = 1024;
const MAX_PORT = 65535;
const MIN_TIMEOUT_MS = 200;
const MAX_TIMEOUT_MS = 10000;
const MAX_TOKEN_LENGTH = 256;
const MAX_PROPERTIES_STRING_LENGTH = 4096;
const MAX_PROPERTY_STRING_LENGTH = 512;
const MAX_PROPERTY_ARRAY_LENGTH = 16;
const MAX_RESPONSE_BYTES = 65536;

const ALLOWED_LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);
const FORBIDDEN_PROPERTY_KEYS = new Set(['constructor', 'prototype']);

const OPERATOR_REGEX = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const PROPERTY_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_]*$/;

const SPACE_TYPES = [
  { label: 'Any / Current Context (EMPTY)', value: 'EMPTY' },
  { label: '3D Viewport (VIEW_3D)', value: 'VIEW_3D' },
  { label: 'Image Editor (IMAGE_EDITOR)', value: 'IMAGE_EDITOR' },
  { label: 'Node Editor (NODE_EDITOR)', value: 'NODE_EDITOR' },
  { label: 'Video Sequencer (SEQUENCE_EDITOR)', value: 'SEQUENCE_EDITOR' },
  { label: 'Movie Clip Editor (CLIP_EDITOR)', value: 'CLIP_EDITOR' },
  { label: 'Dope Sheet (DOPESHEET_EDITOR)', value: 'DOPESHEET_EDITOR' },
  { label: 'Graph Editor (GRAPH_EDITOR)', value: 'GRAPH_EDITOR' },
  { label: 'NLA Editor (NLA_EDITOR)', value: 'NLA_EDITOR' },
  { label: 'Text Editor (TEXT_EDITOR)', value: 'TEXT_EDITOR' },
  { label: 'Python Console (CONSOLE)', value: 'CONSOLE' },
  { label: 'Info (INFO)', value: 'INFO' },
  { label: 'Top Bar (TOPBAR)', value: 'TOPBAR' },
  { label: 'Status Bar (STATUSBAR)', value: 'STATUSBAR' },
  { label: 'Outliner (OUTLINER)', value: 'OUTLINER' },
  { label: 'Properties (PROPERTIES)', value: 'PROPERTIES' },
  { label: 'File Browser (FILE_BROWSER)', value: 'FILE_BROWSER' },
  { label: 'Spreadsheet (SPREADSHEET)', value: 'SPREADSHEET' },
  { label: 'Preferences (PREFERENCES)', value: 'PREFERENCES' }
];

const ALLOWED_SPACE_TYPES = new Set(SPACE_TYPES.map((item) => item.value));

// deckboard-kit@1.0.0 does not re-export Icons from src/index.ts.
const ICONS = {
  fontAwesomeSolid: 'fas',
  fontAwesomeBrand: 'fab',
  ionicons: 'ion'
};

const ACTIONS = {
  EXECUTE_KEYMAP: 'execute-keymap',
  CHECK_CONNECTION: 'check-connection'
};

module.exports = {
  DEFAULT_HOST,
  DEFAULT_PORT,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_SPACE_TYPE,
  PROTOCOL_VERSION,
  TOKEN_HEADER,
  MIN_PORT,
  MAX_PORT,
  MIN_TIMEOUT_MS,
  MAX_TIMEOUT_MS,
  MAX_TOKEN_LENGTH,
  MAX_PROPERTIES_STRING_LENGTH,
  MAX_PROPERTY_STRING_LENGTH,
  MAX_PROPERTY_ARRAY_LENGTH,
  MAX_RESPONSE_BYTES,
  ALLOWED_LOOPBACK_HOSTS,
  FORBIDDEN_PROPERTY_KEYS,
  OPERATOR_REGEX,
  PROPERTY_KEY_REGEX,
  SPACE_TYPES,
  ALLOWED_SPACE_TYPES,
  ICONS,
  ACTIONS
};
