// Durable Object: one per Figma token. Holds the WebSocket of the "Hermes Bridge" plugin
// and relays JSON-RPC calls from MCP tools to the plugin running inside the open Figma file.
import { DurableObject } from 'cloudflare:workers';

export class Bridge extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.pending = new Map();
    this.seq = 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    for (const old of this.ctx.getWebSockets()) { try { old.close(1000, 'replaced'); } catch {} }
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': 'figma-mcp' } });
  }

  webSocketMessage(_ws, data) {
    let m; try { m = JSON.parse(data); } catch { return; }
    const p = this.pending.get(m.id);
    if (!p) return;
    this.pending.delete(m.id);
    clearTimeout(p.timer);
    m.error ? p.reject(new Error(m.error)) : p.resolve(m.result);
  }

  webSocketClose(ws) {
    try { ws.close(); } catch {}
    if (this.ctx.getWebSockets().length === 0) this.failAll('Figma plugin disconnected');
  }
  webSocketError() { if (this.ctx.getWebSockets().length === 0) this.failAll('Figma plugin connection error'); }

  failAll(msg) {
    for (const [id, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(msg)); this.pending.delete(id); }
  }

  async call(method, params = {}, timeoutMs = 45_000) {
    const [ws] = this.ctx.getWebSockets();
    if (!ws) throw new Error('Figma plugin "Hermes Bridge" is not connected. Ask the user to open the target file in Figma and run Plugins → Development → Hermes Bridge, enter the token and press Connect.');
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Figma plugin did not answer in ${timeoutMs / 1000}s (is the Figma tab in the background or the plugin window closed?)`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try { ws.send(JSON.stringify({ id, method, params })); } catch (e) { clearTimeout(timer); this.pending.delete(id); reject(e); }
    });
  }
}
