// Hermes Bridge: Figma plugin. This main thread edits the document; ui.html holds the WebSocket to the Worker.
figma.showUI(__html__, { width: 300, height: 190 });
figma.clientStorage.getAsync('token').then((t) => figma.ui.postMessage({ type: 'init', token: t || '' }));
figma.ui.onmessage = async (msg) => {
  if (msg.type === 'save-token') return figma.clientStorage.setAsync('token', msg.token);
  if (msg.type !== 'rpc') return;
  try {
    const result = await handle(msg.method, msg.params || {});
    figma.ui.postMessage({ type: 'rpc-result', id: msg.id, result });
  } catch (e) {
    figma.ui.postMessage({ type: 'rpc-result', id: msg.id, error: String((e && e.message) || e) });
  }
};

const WEIGHTS = { 100: 'Thin', 200: 'ExtraLight', 300: 'Light', 400: 'Regular', 500: 'Medium', 600: 'Semi Bold', 700: 'Bold', 800: 'ExtraBold', 900: 'Black' };
const round = (n) => Math.round(n * 100) / 100;

async function loadFont(family, weight) {
  const style = WEIGHTS[weight || 400] || 'Regular';
  for (const f of [{ family: family || 'Inter', style }, { family: 'Inter', style }, { family: 'Inter', style: 'Regular' }]) {
    try { await figma.loadFontAsync(f); return f; } catch (e) { /* try next */ }
  }
  throw new Error('cannot load font ' + family);
}

function parseColor(c) {
  if (typeof c !== 'string') throw new Error('color must be a hex string like #1a2b3c');
  let h = c.trim().replace('#', '');
  if (h.length === 3 || h.length === 4) h = h.split('').map((x) => x + x).join('');
  if (!/^[0-9a-f]{6}([0-9a-f]{2})?$/i.test(h)) throw new Error('bad color ' + c);
  const n = (i) => parseInt(h.slice(i, i + 2), 16) / 255;
  return { r: n(0), g: n(2), b: n(4), a: h.length === 8 ? n(6) : 1 };
}
function paintOf(f) {
  if (typeof f === 'string') { const c = parseColor(f); return { type: 'SOLID', color: { r: c.r, g: c.g, b: c.b }, opacity: c.a }; }
  if (f && Array.isArray(f.linear)) {
    const a = ((f.angle === undefined ? 90 : f.angle) * Math.PI) / 180, cs = Math.cos(a), sn = Math.sin(a);
    return {
      type: 'GRADIENT_LINEAR',
      gradientTransform: [[cs, sn, 0.5 - 0.5 * cs - 0.5 * sn], [-sn, cs, 0.5 + 0.5 * sn - 0.5 * cs]],
      gradientStops: f.linear.map(([color, position]) => ({ position, color: parseColor(color) })),
    };
  }
  throw new Error('fill must be "#hex" or {linear:[[color,pos],...],angle}');
}
const fillsOf = (v) => (v === 'none' || v === null ? [] : Array.isArray(v) ? v.map(paintOf) : [paintOf(v)]);
const pad = (p) => (typeof p === 'number' ? [p, p, p, p] : p.length === 2 ? [p[0], p[1], p[0], p[1]] : p);
const ALIGN = { start: 'MIN', center: 'CENTER', end: 'MAX', between: 'SPACE_BETWEEN' };

async function getNode(id) {
  const n = await figma.getNodeByIdAsync(id);
  if (!n) throw new Error('node not found: ' + id);
  return n;
}

// Applies a flat style spec. Order matters: geometry, layout, then sizing (needs the node in its parent).
async function applyProps(node, p, warn) {
  const T = (what, fn) => { try { fn(); } catch (e) { warn.push(node.name + ': ' + what + ': ' + e.message); } };
  if (p.name !== undefined) node.name = p.name;
  if (node.type === 'TEXT') {
    const cur = node.fontName && node.fontName.family ? node.fontName : null;
    const fn = p.fontFamily || p.fontWeight || !cur ? await loadFont(p.fontFamily || (cur && cur.family), p.fontWeight) : cur;
    await figma.loadFontAsync(fn);
    node.fontName = fn;
    if (p.characters !== undefined) node.characters = String(p.characters);
    if (p.fontSize !== undefined) node.fontSize = p.fontSize;
    if (p.textAlign) node.textAlignHorizontal = p.textAlign.toUpperCase();
    if (p.lineHeight !== undefined) node.lineHeight = typeof p.lineHeight === 'number' ? { value: p.lineHeight, unit: 'PIXELS' } : { value: parseFloat(p.lineHeight), unit: 'PERCENT' };
    if (p.letterSpacing !== undefined) node.letterSpacing = { value: p.letterSpacing, unit: 'PIXELS' };
    if (p.fill === undefined && p.color !== undefined) p = Object.assign({}, p, { fill: p.color });
  }
  if (p.fill !== undefined) T('fill', () => { node.fills = fillsOf(p.fill); });
  if (p.stroke !== undefined) T('stroke', () => { node.strokes = fillsOf(p.stroke); if (!node.strokeWeight) node.strokeWeight = 1; });
  if (p.strokeWeight !== undefined) node.strokeWeight = p.strokeWeight;
  if (p.radius !== undefined) T('radius', () => {
    if (Array.isArray(p.radius)) { node.topLeftRadius = p.radius[0]; node.topRightRadius = p.radius[1]; node.bottomRightRadius = p.radius[2]; node.bottomLeftRadius = p.radius[3]; } else node.cornerRadius = p.radius;
  });
  if (p.opacity !== undefined) node.opacity = p.opacity;
  if (p.visible !== undefined) node.visible = p.visible;
  if (p.rotation !== undefined) node.rotation = p.rotation;
  if (p.clip !== undefined && 'clipsContent' in node) node.clipsContent = p.clip;
  if (p.shadow) T('shadow', () => {
    const s = Array.isArray(p.shadow) ? p.shadow : [p.shadow];
    node.effects = s.map((e) => { const c = parseColor(e.color || '#00000040'); return { type: 'DROP_SHADOW', color: c, offset: { x: e.x || 0, y: e.y || 4 }, radius: e.blur === undefined ? 8 : e.blur, spread: e.spread || 0, visible: true, blendMode: 'NORMAL' }; });
  });
  if (p.layout && 'layoutMode' in node) {
    node.layoutMode = p.layout === 'row' ? 'HORIZONTAL' : p.layout === 'column' ? 'VERTICAL' : 'NONE';
    if (p.gap !== undefined) node.itemSpacing = p.gap;
    if (p.padding !== undefined) { const [t, r, b, l] = pad(p.padding); node.paddingTop = t; node.paddingRight = r; node.paddingBottom = b; node.paddingLeft = l; }
    if (p.align) node.primaryAxisAlignItems = ALIGN[p.align];
    if (p.crossAlign) node.counterAxisAlignItems = ALIGN[p.crossAlign];
    if (p.wrap) node.layoutWrap = 'WRAP';
  }
  if (p.x !== undefined) node.x = p.x;
  if (p.y !== undefined) node.y = p.y;
  // Sizing: number = fixed, 'hug', 'fill'.
  const fixed = (k) => (typeof p[k] === 'number' ? p[k] : undefined);
  const w = fixed('width'), h = fixed('height');
  if ((w !== undefined || h !== undefined) && 'resize' in node) T('size', () => node.resize(Math.max(0.01, w === undefined ? node.width : w), Math.max(0.01, h === undefined ? node.height : h)));
  if (node.type === 'TEXT' && w !== undefined) node.textAutoResize = 'HEIGHT';
  for (const [key, prop] of [['width', 'layoutSizingHorizontal'], ['height', 'layoutSizingVertical']]) {
    const v = p[key];
    if (v === 'hug' || v === 'fill') T(key, () => { node[prop] = v === 'hug' ? 'HUG' : 'FILL'; });
  }
  if (p.position === 'absolute') T('position', () => { node.layoutPositioning = 'ABSOLUTE'; });
}

async function build(spec, parent, warn) {
  let node;
  switch ((spec.type || 'FRAME').toUpperCase()) {
    case 'FRAME': node = figma.createFrame(); break;
    case 'COMPONENT': node = figma.createComponent(); break;
    case 'RECTANGLE': node = figma.createRectangle(); break;
    case 'ELLIPSE': node = figma.createEllipse(); break;
    case 'LINE': node = figma.createLine(); break;
    case 'TEXT': node = figma.createText(); break;
    case 'SVG': node = figma.createNodeFromSvg(spec.svg); break;
    default: throw new Error('unknown type ' + spec.type);
  }
  parent.appendChild(node);
  const p = Object.assign({}, spec);
  if (node.type !== 'TEXT' && node.type !== 'SVG' && p.fill === undefined) p.fill = 'none';
  if (node.type === 'TEXT' && p.fill === undefined && p.color === undefined) p.color = '#000000';
  if ((node.type === 'FRAME' || node.type === 'COMPONENT') && p.layout) {
    if (p.width === undefined) p.width = 'hug';
    if (p.height === undefined) p.height = 'hug';
  }
  if (node.type === 'SVG') delete p.svg;
  await applyProps(node, p, warn);
  const out = { id: node.id, name: node.name, type: node.type };
  if (Array.isArray(spec.children) && spec.children.length) {
    out.children = [];
    for (const c of spec.children) out.children.push(await build(c, node, warn));
  }
  out.width = round(node.width); out.height = round(node.height);
  return out;
}

const describePaint = (f) => (f.type === 'SOLID' ? '#' + [f.color.r, f.color.g, f.color.b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('') + (f.opacity !== undefined && f.opacity < 1 ? '@' + round(f.opacity) : '') : f.type);
function ser(n, depth) {
  const o = { id: n.id, name: n.name, type: n.type };
  if ('x' in n) { o.x = round(n.x); o.y = round(n.y); o.width = round(n.width); o.height = round(n.height); }
  if (n.type === 'TEXT') { o.characters = n.characters; o.fontSize = n.fontSize; if (n.fontName && n.fontName.family) o.font = n.fontName.family + ' ' + n.fontName.style; }
  if ('fills' in n && Array.isArray(n.fills) && n.fills.length) o.fill = n.fills.map(describePaint);
  if ('strokes' in n && n.strokes.length) o.stroke = n.strokes.map(describePaint);
  if (n.layoutMode && n.layoutMode !== 'NONE') { o.layout = n.layoutMode === 'HORIZONTAL' ? 'row' : 'column'; o.gap = n.itemSpacing; }
  if (typeof n.cornerRadius === 'number' && n.cornerRadius) o.radius = n.cornerRadius;
  if ('children' in n) { if (depth > 0) o.children = n.children.map((c) => ser(c, depth - 1)); else o.childCount = n.children.length; }
  return o;
}

async function handle(method, a) {
  const warn = [];
  switch (method) {
    case 'ping':
      return { file: figma.root.name, page: figma.currentPage.name, pageId: figma.currentPage.id, user: figma.currentUser && figma.currentUser.name };
    case 'create': {
      const parent = a.parent ? await getNode(a.parent) : figma.currentPage;
      if (!('appendChild' in parent)) throw new Error('parent cannot have children');
      const created = [];
      for (const spec of a.nodes) {
        const s = Object.assign({}, spec);
        if (parent.type === 'PAGE' && s.x === undefined) {
          s.x = parent.children.reduce((m, c) => Math.max(m, c.x + c.width), -100) + 100;
          if (s.y === undefined) s.y = 0;
        }
        created.push(await build(s, parent, warn));
      }
      if (a.select !== false && created.length) { const ns = []; for (const c of created) ns.push(await getNode(c.id)); figma.currentPage.selection = ns; figma.viewport.scrollAndZoomIntoView(ns); }
      return { created, warnings: warn };
    }
    case 'update': {
      const node = await getNode(a.id);
      await applyProps(node, a.props || {}, warn);
      if (a.parent) { const np = await getNode(a.parent); if (a.index === undefined) np.appendChild(node); else np.insertChild(a.index, node); }
      return { node: ser(node, 0), warnings: warn };
    }
    case 'delete': {
      for (const id of a.ids) (await getNode(id)).remove();
      return { deleted: a.ids };
    }
    case 'clone': {
      const c = (await getNode(a.id)).clone();
      if (a.x !== undefined) c.x = a.x;
      if (a.y !== undefined) c.y = a.y;
      return { node: ser(c, 0) };
    }
    case 'read': {
      const nodes = a.ids ? await Promise.all(a.ids.map(getNode)) : figma.currentPage.children;
      return nodes.map((n) => ser(n, a.depth === undefined ? 2 : a.depth));
    }
    case 'selection':
      return { page: figma.currentPage.name, selection: figma.currentPage.selection.map((n) => ser(n, a.depth === undefined ? 1 : a.depth)) };
    case 'select': {
      const ns = await Promise.all(a.ids.map(getNode));
      figma.currentPage.selection = ns;
      if (a.zoom !== false) figma.viewport.scrollAndZoomIntoView(ns);
      return { selected: a.ids };
    }
    case 'export': {
      const n = await getNode(a.id);
      const fmt = (a.format || 'PNG').toUpperCase();
      const bytes = await n.exportAsync(fmt === 'SVG' ? { format: 'SVG' } : { format: fmt, constraint: { type: 'SCALE', value: a.scale || 1 } });
      return { format: fmt, base64: figma.base64Encode(bytes), bytes: bytes.length };
    }
    case 'pages': {
      if (a.action === 'add') { const p = figma.createPage(); p.name = a.name || 'Page'; return { id: p.id, name: p.name }; }
      if (a.action === 'goto') { const p = await getNode(a.id); await figma.setCurrentPageAsync(p); return { page: p.name }; }
      return figma.root.children.map((p) => ({ id: p.id, name: p.name, current: p.id === figma.currentPage.id }));
    }
    default:
      throw new Error('unknown method ' + method);
  }
}
