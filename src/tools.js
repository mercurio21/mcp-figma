// Cloudflare Worker: MCP server for Figma (read-only, REST API).
// Stateless (createMcpHandler); the caller's Figma personal access token arrives on every request:
//   X-Figma-Token: <figd_...>   or   X-API-Key: <figd_...>   or   Authorization: Bearer <figd_...>
// The router stores it per agent (BYOK). The Worker keeps no secrets.
import { McpServer } from '@modelcontextprotocol/server';
import { createMcpHandler } from 'agents/mcp/server';
import { z } from 'zod';

const API = 'https://api.figma.com/v1';
const MAX_OUT = 100_000;


export function parseToken(headers) {
  const h = (n) => headers.get(n)?.trim();
  const bearer = /^Bearer\s+(.+)$/i.exec(h('authorization') ?? '')?.[1]?.trim();
  return h('x-figma-token') || h('x-api-key') || bearer || undefined;
}

const trunc = (s) => (s.length > MAX_OUT ? s.slice(0, MAX_OUT) + `\n…[truncated ${s.length - MAX_OUT} chars]` : s);
const ok = (data) => ({ content: [{ type: 'text', text: trunc(typeof data === 'string' ? data : JSON.stringify(data)) }] });
const fail = (msg) => ({ isError: true, content: [{ type: 'text', text: msg }] });

async function figma(token, path, query = {}) {
  if (!token) throw new Error('No Figma token. Store a personal access token (figd_...) for this server on the router (BYOK).');
  const url = new URL(API + path);
  for (const [k, v] of Object.entries(query)) if (v !== undefined && v !== '') url.searchParams.set(k, String(v));
  const r = await fetch(url, { headers: { 'X-Figma-Token': token, Accept: 'application/json' } });
  const text = await r.text();
  if (!r.ok) throw new Error(`Figma API ${r.status} for ${path}: ${text.slice(0, 300)}${r.status === 403 ? ' (token lacks a scope or access to this file)' : ''}`);
  return JSON.parse(text);
}

// Compact a node tree: keep what is needed to rebuild a UI, drop heavy/noisy fields.
const DROP = new Set(['absoluteRenderBounds', 'overrides', 'transitionNodeID', 'transitionDuration', 'transitionEasing', 'prototypeStartNodeID', 'interactions', 'exportSettings', 'pluginData', 'sharedPluginData']);
export function slim(node, depth = Infinity) {
  if (Array.isArray(node)) return node.map((n) => slim(n, depth));
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [k, v] of Object.entries(node)) {
    if (DROP.has(k)) continue;
    if (k === 'children') { if (depth > 0) out.children = v.map((c) => slim(c, depth - 1)); else out.childCount = v.length; continue; }
    out[k] = slim(v, depth);
  }
  return out;
}

// Accepts a bare file key or a figma.com URL (design/file/board/proto) with optional node-id.
export function parseFigmaRef(ref) {
  const m = /figma\.com\/(?:design|file|board|proto|make)\/([a-zA-Z0-9]+)/.exec(ref);
  if (!m) return { fileKey: ref.trim() };
  const nodeId = new URL(ref).searchParams.get('node-id');
  return { fileKey: m[1], nodeId: nodeId?.replace(/-/g, ':') };
}

export function build(token, bridge) {
  const srv = new McpServer({ name: 'figma', version: '0.1.0' });
  const T = (name, description, shape, fn, readOnly = true) =>
    srv.registerTool(name, { description, inputSchema: z.object(shape), annotations: { readOnlyHint: readOnly } },
      async (args) => { try { const r = await fn(args); return r?.content ? r : ok(r); } catch (e) { return fail(e?.message || String(e)); } });
  const file = z.string().describe('File key or full figma.com URL (node-id in the URL is used when nodeIds is omitted)');
  const nodeIds = z.array(z.string()).optional().describe('Node ids like "12:34"');

  T('get_figma_data', 'Get a Figma file (or only specific nodes) as a compact JSON tree: layout, text, fills, styles, components. Start with a small depth, then request specific nodeIds.', {
    file, nodeIds, depth: z.number().int().min(0).max(10).optional().describe('How many levels of children to keep (default 3 for a whole file, unlimited for nodeIds)'),
  }, async ({ file, nodeIds, depth }) => {
    const ref = parseFigmaRef(file);
    const ids = nodeIds?.length ? nodeIds : ref.nodeId ? [ref.nodeId] : [];
    if (ids.length) {
      const d = await figma(token, `/files/${ref.fileKey}/nodes`, { ids: ids.join(','), geometry: 'paths' });
      return { name: d.name, lastModified: d.lastModified, nodes: Object.fromEntries(Object.entries(d.nodes).map(([k, v]) => [k, v && { document: slim(v.document, depth ?? Infinity), components: v.components, styles: v.styles }])) };
    }
    const d = await figma(token, `/files/${ref.fileKey}`, { depth: (depth ?? 3) + 1 });
    return { name: d.name, lastModified: d.lastModified, version: d.version, document: slim(d.document, depth ?? 3), components: d.components, styles: d.styles };
  });

  T('get_image_urls', 'Render nodes to images and return temporary download URLs (png, jpg, svg, pdf).', {
    file, nodeIds: z.array(z.string()).min(1).describe('Node ids like "12:34"'),
    format: z.enum(['png', 'jpg', 'svg', 'pdf']).default('png'), scale: z.number().min(0.01).max(4).default(2),
  }, async ({ file, nodeIds, format, scale }) => {
    const { fileKey } = parseFigmaRef(file);
    const d = await figma(token, `/images/${fileKey}`, { ids: nodeIds.join(','), format, scale });
    return d.images;
  });

  T('get_image_fills', 'URLs of all images used as fills in a file (original uploaded bitmaps by imageRef).', { file }, async ({ file }) => {
    const { fileKey } = parseFigmaRef(file);
    return (await figma(token, `/files/${fileKey}/images`)).meta?.images;
  });

  T('get_components', 'List components of a file (name, description, node id, containing frame).', { file }, async ({ file }) => {
    const { fileKey } = parseFigmaRef(file);
    return (await figma(token, `/files/${fileKey}/components`)).meta?.components;
  });

  T('get_styles', 'List published styles of a file (fill, text, effect, grid).', { file }, async ({ file }) => {
    const { fileKey } = parseFigmaRef(file);
    return (await figma(token, `/files/${fileKey}/styles`)).meta?.styles;
  });

  T('get_variables', 'Local variables and collections of a file (design tokens). Needs Enterprise and the file_variables:read scope.', { file }, async ({ file }) => {
    const { fileKey } = parseFigmaRef(file);
    return (await figma(token, `/files/${fileKey}/variables/local`)).meta;
  });

  T('get_comments', 'Comments of a file.', { file }, async ({ file }) => {
    const { fileKey } = parseFigmaRef(file);
    return (await figma(token, `/files/${fileKey}/comments`)).comments.map((c) => ({ id: c.id, user: c.user?.handle, message: c.message, resolved: !!c.resolved_at, createdAt: c.created_at, node: c.client_meta?.node_id }));
  });

  T('whoami', 'Check the token: returns the Figma user it belongs to.', {}, async () => {
    const d = await figma(token, '/me');
    return { id: d.id, handle: d.handle, email: d.email };
  });

  // ---- Design tools: need the "Hermes Bridge" plugin running in the open Figma file ----
  const B = (method, params) => { if (!bridge) throw new Error('bridge unavailable'); return bridge(method, params); };
  const id = z.string().describe('Node id like "12:34"');
  const SPEC = `Node spec (JSON): {type: FRAME|COMPONENT|RECTANGLE|ELLIPSE|LINE|TEXT|SVG, name, children:[spec], width/height: number|"hug"|"fill", x,y,
  fill: "#rrggbb[aa]" | "none" | {linear:[["#fff",0],["#000",1]],angle:90} | [fills], stroke, strokeWeight, radius: n|[tl,tr,br,bl], opacity, clip, shadow:{x,y,blur,spread,color},
  layout: "row"|"column" (auto layout), gap, padding: n|[v,h]|[t,r,b,l], align: start|center|end|between (main axis), crossAlign: start|center|end, wrap, position:"absolute",
  TEXT: characters, fontSize, fontFamily (default Inter), fontWeight 100-900, color, textAlign left|center|right, lineHeight (px number or "150%"), letterSpacing; SVG: svg markup}.
  Frames with layout default to hug sizing. Children inside an auto-layout frame are positioned by the layout; top-level nodes on a page are placed to the right of existing content.`;

  T('design_status', 'Check that the Hermes Bridge plugin is connected; returns the open file, page and user. Call first before any design_* tool.', {}, () => B('ping'));
  T('design_read', 'Read nodes of the current page (default: top-level children) with layout/fills/text. Use to see what the user already drew.', { ids: z.array(z.string()).optional(), depth: z.number().int().min(0).max(8).optional() }, (a) => B('read', a));
  T('design_selection', 'What the user currently has selected in Figma. Use it to follow "this button", "the selected frame".', { depth: z.number().int().min(0).max(8).optional() }, (a) => B('selection', a));
  T('design_create', `Create nodes (whole trees in one call). Prefer building a section per call, with auto layout, then check with design_screenshot.\n${SPEC}`, {
    parent: z.string().optional().describe('Parent node id; omitted = current page'), nodes: z.array(z.record(z.string(), z.any())).min(1), select: z.boolean().optional().describe('Select and zoom to the result (default true)'),
  }, (a) => B('create', a), false);
  T('design_update', 'Change properties of a node (same props as in the node spec, plus characters for text) and optionally move it to another parent/index.', {
    id, props: z.record(z.string(), z.any()), parent: z.string().optional(), index: z.number().int().optional(),
  }, (a) => B('update', a), false);
  T('design_delete', 'Delete nodes. Ask the user before deleting things you did not create.', { ids: z.array(z.string()).min(1) }, (a) => B('delete', a), false);
  T('design_clone', 'Duplicate a node, optionally at x/y.', { id, x: z.number().optional(), y: z.number().optional() }, (a) => B('clone', a), false);
  T('design_select', 'Select nodes and scroll the user\'s viewport to them (to show what you are talking about).', { ids: z.array(z.string()).min(1), zoom: z.boolean().optional() }, (a) => B('select', a), false);
  T('design_pages', 'List pages, add a page, or switch to a page.', { action: z.enum(['list', 'add', 'goto']).default('list'), name: z.string().optional(), id: z.string().optional() }, (a) => B('pages', a), false);
  T('design_screenshot', 'Render a node to a PNG image so you can look at your own work. Use after every meaningful change.', { id, scale: z.number().min(0.1).max(3).default(1) }, async (a) => {
    const r = await B('export', { id: a.id, format: 'PNG', scale: a.scale });
    return { content: [{ type: 'image', data: r.base64, mimeType: 'image/png' }] };
  });

  return srv;
}

