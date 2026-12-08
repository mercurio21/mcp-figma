// Cloudflare Worker: MCP server for Figma. Read tools use the REST API; design_* tools drive the
// "Hermes Bridge" plugin (plugin/) through a per-token Durable Object, so the agent can build designs
// in a file the user has open. Stateless otherwise; the personal access token arrives on every request:
//   X-Figma-Token / X-API-Key / Authorization: Bearer
import { createMcpHandler } from 'agents/mcp/server';
import { build, parseToken } from './tools.js';
export { Bridge } from './bridge.js';

async function sha256(s) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
const stubFor = async (env, token) => env.BRIDGE.get(env.BRIDGE.idFromName(await sha256(token)));

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/healthz') return new Response('ok');

    if (url.pathname === '/bridge') {
      if (request.headers.get('upgrade')?.toLowerCase() !== 'websocket') return new Response('expected websocket', { status: 426 });
      const token = (request.headers.get('sec-websocket-protocol') ?? '').split(',').map((s) => s.trim()).find((s) => s.startsWith('tok.'))?.slice(4);
      if (!token) return new Response('missing token', { status: 401 });
      return (await stubFor(env, token)).fetch(request);
    }

    if (url.pathname !== '/mcp') return new Response('not found', { status: 404 });
    const token = parseToken(request.headers);
    const bridge = async (method, params) => {
      if (!token) throw new Error('No Figma token for the bridge.');
      return (await stubFor(env, token)).call(method, params);
    };
    return createMcpHandler(() => build(token, bridge), { route: '/mcp' })(request, env, ctx);
  },
};
