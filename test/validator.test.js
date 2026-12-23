'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SPACE_TYPES } = require('../src/constants');
const {
  ValidationError,
  normalizeConfig,
  validateOperator,
  validateSpaceType,
  validateProperties,
  validateExecutePayload
} = require('../src/validator');

test('normalizeConfig applies defaults and strips brackets on IPv6 loopback', () => {
  const cfg = normalizeConfig({
    host: { value: ' [::1] ' },
    port: { value: '' },
    timeoutMs: { value: '' },
    token: { value: '  secret-value  ' }
  });

  assert.deepEqual(cfg, {
    host: '::1',
    port: 5055,
    timeoutMs: 2000,
    token: 'secret-value'
  });
});

test('normalizeConfig rejects non-loopback hosts, invalid ports, invalid timeouts, and CRLF tokens', () => {
  assert.throws(() => normalizeConfig({ host: { value: '0.0.0.0' } }), ValidationError);
  assert.throws(() => normalizeConfig({ host: { value: 'example.com' } }), ValidationError);
  assert.throws(() => normalizeConfig({ port: { value: '80' } }), ValidationError);
  assert.throws(() => normalizeConfig({ port: { value: '5055abc' } }), ValidationError);
  assert.throws(() => normalizeConfig({ port: { value: '70000' } }), ValidationError);
  assert.throws(() => normalizeConfig({ timeoutMs: { value: '50' } }), ValidationError);
  assert.throws(() => normalizeConfig({ timeoutMs: { value: '20000' } }), ValidationError);
  assert.throws(() => normalizeConfig({ token: { value: 'bad\r\nheader' } }), ValidationError);
});

test('validateOperator accepts valid Blender idnames and rejects invalid input', () => {
  assert.equal(validateOperator('mesh.primitive_cube_add'), 'mesh.primitive_cube_add');
  assert.equal(validateOperator('  object.mode_set  '), 'object.mode_set');

  assert.throws(() => validateOperator(''), ValidationError);
  assert.throws(() => validateOperator('mesh'), ValidationError);
  assert.throws(() => validateOperator('Mesh.PrimitiveCubeAdd'), ValidationError);
  assert.throws(() => validateOperator('os.system("id")'), ValidationError);
  assert.throws(() => validateOperator('mesh.__import__'), ValidationError);
  assert.throws(() => validateOperator('a.b.c'), ValidationError);
  assert.throws(() => validateOperator(null), ValidationError);
});

test('validateSpaceType defaults to VIEW_3D and enforces allow-list', () => {
  assert.equal(validateSpaceType(''), 'VIEW_3D');
  assert.equal(validateSpaceType(undefined), 'VIEW_3D');
  assert.equal(validateSpaceType('node_editor'), 'NODE_EDITOR');
  assert.deepEqual(
    SPACE_TYPES.map((item) => item.value),
    [
      'EMPTY',
      'VIEW_3D',
      'IMAGE_EDITOR',
      'NODE_EDITOR',
      'SEQUENCE_EDITOR',
      'CLIP_EDITOR',
      'DOPESHEET_EDITOR',
      'GRAPH_EDITOR',
      'NLA_EDITOR',
      'TEXT_EDITOR',
      'CONSOLE',
      'INFO',
      'TOPBAR',
      'STATUSBAR',
      'OUTLINER',
      'PROPERTIES',
      'FILE_BROWSER',
      'SPREADSHEET',
      'PREFERENCES'
    ]
  );
  for (const { value } of SPACE_TYPES) {
    assert.equal(validateSpaceType(value.toLowerCase()), value);
  }
  assert.throws(() => validateSpaceType('WINDOW'), ValidationError);
  assert.throws(() => validateSpaceType('UNKNOWN_AREA'), ValidationError);
});

test('validateProperties validates JSON syntax, keys, and flat primitive values', () => {
  assert.deepEqual(validateProperties(''), {});
  assert.deepEqual(validateProperties('{"mode":"EDIT","size":2,"align":true,"location":[0,1.5,-2]}'), {
    mode: 'EDIT',
    size: 2,
    align: true,
    location: [0, 1.5, -2]
  });

  assert.throws(() => validateProperties('{bad json'), ValidationError);
  assert.throws(() => validateProperties('[1,2,3]'), ValidationError);
  assert.throws(() => validateProperties('{"__proto__":{"polluted":true}}'), ValidationError);
  assert.throws(() => validateProperties('{"_private":1}'), ValidationError);
  assert.throws(() => validateProperties('{"constructor":"x"}'), ValidationError);
  assert.throws(() => validateProperties('{"nested":{"a":1}}'), ValidationError);
  assert.throws(() => validateProperties(`{"arr":${JSON.stringify(new Array(17).fill(0))}}`), ValidationError);
});

test('validateExecutePayload combines operator, spaceType, and properties', () => {
  const payload = validateExecutePayload({
    operator: 'object.mode_set',
    spaceType: 'VIEW_3D',
    properties: '{"mode":"EDIT"}'
  });

  assert.deepEqual(payload, {
    operator: 'object.mode_set',
    spaceType: 'VIEW_3D',
    properties: { mode: 'EDIT' }
  });
});
