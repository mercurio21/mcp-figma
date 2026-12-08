# mcp-figma

Read-only MCP server for [Figma](https://www.figma.com/developers/api) on a stateless Cloudflare Worker (`createMcpHandler` from the Agents SDK). Built to sit behind the LiteLLM router, which stores each agent's Figma personal access token (BYOK). Works with private team files that an OAuth app can't reach.

## Tools

| Tool | What it does |
|---|---|
| `get_figma_data` | File or specific nodes as a compact JSON tree (layout, text, fills, styles); `depth` limits children |
| `get_image_urls` | Render nodes to png/jpg/svg/pdf, return temporary URLs |
| `get_image_fills` | URLs of bitmaps used as fills |
| `get_components`, `get_styles` | Components and published styles of a file |
| `get_variables` | Local variables / design tokens (Enterprise, scope `file_variables:read`) |
| `get_comments` | File comments |
| `whoami` | Check the token |

`file` takes a file key or a full figma.com URL (`node-id` in the URL is used as the node).

## Credentials (BYOK)

Token on every request, any of: `X-Figma-Token: figd_...`, `X-API-Key: figd_...`, `Authorization: Bearer figd_...`. Create it in Figma → Settings → Security → Personal access tokens with `File content: Read` and `File metadata: Read`. The Worker keeps no secrets and no bindings. `initialize` and `tools/list` work without a token; tool calls then return a hint.

## Deploy

Cloudflare Workers Builds: Workers & Pages → Create → Import a repository → this repo. The Worker name must be `mcp-figma`. Or `npx wrangler deploy`. Endpoint: `https://mcp-figma.<subdomain>.workers.dev/mcp`.

## Router (LiteLLM) registration

```json
PUT /v1/mcp/server
{
  "server_name": "figma", "alias": "figma", "transport": "http",
  "url": "https://mcp-figma.<subdomain>.workers.dev/mcp",
  "auth_type": "api_key", "is_byok": true, "allow_all_keys": true,
  "byok_description": ["Figma → Settings → Security → Personal access tokens → Generate new token (File content: Read, File metadata: Read)", "Paste the figd_... token"]
}
```

## Tests

`npm test` (unit), `npm run test:e2e` (local workerd via `wrangler dev`). CI also runs `wrangler deploy --dry-run`.

## Designing in Figma (design_* tools)

The Figma REST API cannot edit a canvas, so the agent drives the **Hermes Bridge** plugin (`plugin/`) over a WebSocket. The Worker keeps one Durable Object per token (sha-256 of the token as the name); it holds the plugin's socket and relays calls from the MCP tools.

Install (once): Figma desktop → Plugins → Development → **Import plugin from manifest…** → `plugin/manifest.json`. Then, in the file you want to work on: Plugins → Development → **Hermes Bridge**, paste the same token, Connect, and keep the plugin window open. The user and the agent now work in the same file; the agent sees `design_selection`, builds with `design_create` / `design_update`, and checks itself with `design_screenshot`.

Tools: `design_status`, `design_read`, `design_selection`, `design_create`, `design_update`, `design_delete`, `design_clone`, `design_select`, `design_pages`, `design_screenshot`.

Limits: edits happen only while the plugin window is open in a Figma tab; one plugin connection per token (a new one replaces the old); calls time out after 45 s; Figma desktop is recommended (a background browser tab throttles the plugin).
