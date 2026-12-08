import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToken, parseFigmaRef, slim, build } from '../src/tools.js';

const H = (o) => new Headers(o);
test('token from X-Figma-Token / X-API-Key / Bearer', () => {
  assert.equal(parseToken(H({ 'x-figma-token': ' figd_a ' })), 'figd_a');
  assert.equal(parseToken(H({ 'x-api-key': 'figd_b' })), 'figd_b');
  assert.equal(parseToken(H({ authorization: 'Bearer figd_c' })), 'figd_c');
  assert.equal(parseToken(H({})), undefined);
});
test('parseFigmaRef: key and URLs', () => {
  assert.deepEqual(parseFigmaRef('AbC123'), { fileKey: 'AbC123' });
  assert.deepEqual(parseFigmaRef('https://www.figma.com/design/AbC123/Name?node-id=12-34&t=x'), { fileKey: 'AbC123', nodeId: '12:34' });
  assert.deepEqual(parseFigmaRef('https://www.figma.com/file/Zz9/Name'), { fileKey: 'Zz9', nodeId: undefined });
});
test('slim drops noise and cuts depth', () => {
  const t = { id: '1', interactions: [1], children: [{ id: '2', children: [{ id: '3', children: [] }] }] };
  assert.deepEqual(slim(t, 1), { id: '1', children: [{ id: '2', childCount: 1 }] });
});
test('tools registered', () => {
  assert.deepEqual(Object.keys(build()._registeredTools).sort(), ['design_clone', 'design_create', 'design_delete', 'design_pages', 'design_read', 'design_screenshot', 'design_select', 'design_selection', 'design_status', 'design_update', 'get_comments', 'get_components', 'get_figma_data', 'get_image_fills', 'get_image_urls', 'get_styles', 'get_variables', 'whoami']);
});
test('call without token reports BYOK hint', async () => {
  const r = await build()._registeredTools.whoami.handler({}, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /BYOK/);
});

test('design tools forward to the bridge', async () => {
  const calls = [];
  const srv = build('figd_x', async (m, p) => { calls.push([m, p]); return m === 'export' ? { base64: 'AAAA' } : { ok: 1 }; });
  const t = srv._registeredTools;
  await t.design_create.handler({ nodes: [{ type: 'FRAME' }] }, {});
  const shot = await t.design_screenshot.handler({ id: '1:2', scale: 2 }, {});
  assert.deepEqual(calls[0], ['create', { nodes: [{ type: 'FRAME' }] }]);
  assert.deepEqual(calls[1], ['export', { id: '1:2', format: 'PNG', scale: 2 }]);
  assert.equal(shot.content[0].type, 'image');
});
test('bridge error is returned as tool error', async () => {
  const srv = build('figd_x', async () => { throw new Error('not connected'); });
  const r = await srv._registeredTools.design_status.handler({}, {});
  assert.equal(r.isError, true);
});
