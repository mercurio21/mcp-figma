// Runs the Worker in local workerd (wrangler dev) and speaks MCP over HTTP.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';

const PORT = 8798, BASE = `http://127.0.0.1:${PORT}`;
let dev;
const H = { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-06-18' };
async function rpc(method, params, extra = {}) {
  const r = await fetch(`${BASE}/mcp`, { method: 'POST', headers: { ...H, ...extra }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) });
  const text = await r.text();
  const line = text.split('\n').find((l) => l.startsWith('data: '));
  return { status: r.status, json: line ? JSON.parse(line.slice(6)) : text ? JSON.parse(text) : null };
}
before(async () => {
  dev = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--ip', '127.0.0.1'], { stdio: 'ignore', detached: true });
  for (let i = 0; i < 60; i++) {
    try { if ((await fetch(`${BASE}/healthz`)).ok) return; } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error('wrangler dev did not start');
});
after(() => { try { process.kill(-dev.pid); } catch {} });

test('initialize + tools/list without token', async () => {
  const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } });
  assert.equal(init.json.result.serverInfo.name, 'figma');
  assert.equal((await rpc('tools/list')).json.result.tools.length, 18);
});
test('tool call without token returns BYOK hint', async () => {
  const r = await rpc('tools/call', { name: 'whoami', arguments: {} });
  assert.equal(r.json.result.isError, true);
  assert.match(r.json.result.content[0].text, /BYOK/);
});
test('fake token reaches Figma and is rejected by Figma', async () => {
  const r = await rpc('tools/call', { name: 'whoami', arguments: {} }, { 'x-api-key': 'figd_fake' });
  assert.equal(r.json.result.isError, true);
  assert.match(r.json.result.content[0].text, /Figma API (403|401)/);
});

test('design_status without plugin explains how to connect', async () => {
  const r = await rpc('tools/call', { name: 'design_status', arguments: {} }, { 'x-api-key': 'figd_e2e' });
  assert.equal(r.json.result.isError, true);
  assert.match(r.json.result.content[0].text, /Hermes Bridge/);
});
test('design_create reaches a connected plugin and the answer comes back', async () => {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/bridge`, ['figma-mcp', 'tok.figd_e2e']);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  ws.onmessage = (e) => { const m = JSON.parse(e.data); ws.send(JSON.stringify({ id: m.id, result: { echoed: m.method, nodes: m.params.nodes } })); };
  const r = await rpc('tools/call', { name: 'design_create', arguments: { nodes: [{ type: 'FRAME', name: 'Hero' }] } }, { 'x-api-key': 'figd_e2e' });
  ws.close();
  assert.equal(r.json.result.isError, undefined);
  assert.deepEqual(JSON.parse(r.json.result.content[0].text), { echoed: 'create', nodes: [{ type: 'FRAME', name: 'Hero' }] });
});
test('another token does not see that plugin', async () => {
  const r = await rpc('tools/call', { name: 'design_status', arguments: {} }, { 'x-api-key': 'figd_other' });
  assert.equal(r.json.result.isError, true);
});
