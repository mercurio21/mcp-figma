import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseToken, parseFigmaRef, slim, build } from '../src/index.js';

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
  assert.deepEqual(Object.keys(build()._registeredTools).sort(), ['get_comments', 'get_components', 'get_figma_data', 'get_image_fills', 'get_image_urls', 'get_styles', 'get_variables', 'whoami']);
});
test('call without token reports BYOK hint', async () => {
  const r = await build()._registeredTools.whoami.handler({}, {});
  assert.equal(r.isError, true);
  assert.match(r.content[0].text, /BYOK/);
});
