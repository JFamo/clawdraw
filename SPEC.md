# Clawdraw specification

## Goal

Clawdraw is a local Excalidraw workspace and a provider-neutral MCP server. A human
and any number of coding agents can inspect and update the same diagrams without an
agent needing to understand Excalidraw's raw element format.

## User workflow

1. Run `./start.sh <project>`.
2. Draw normally in the local browser; changes autosave.
3. Start Codex, Claude Code, or another configured MCP client in that project.
4. Ask the agent to read or update the diagram. Browser and agent changes synchronize.

The launcher may register MCP configuration, but it never authenticates providers,
requests API keys, proxies model traffic, or launches provider sessions.

## MCP contract

The stdio server exposes exactly four ordinary tools:

- `list_drawings`: compact IDs, titles, revisions, and update times.
- `read_drawing`: semantic nodes, edges, notes, other elements, current selection,
  revision, and resource URIs. It defaults to the most recently edited drawing.
- `create_drawing`: title plus optional logical nodes, edges, colors, and layout.
- `edit_drawing`: revision-checked node/edge upserts, logical deletion, and layout.

Agents choose stable logical IDs and content. The server owns:

- raw Excalidraw element IDs and defaults;
- node label elements and grouping;
- arrow bindings and edge label placement;
- automatic horizontal, vertical, or grid geometry;
- portable scene validation and safe color palettes;
- mutation IDs, attribution, persistence, revision conflicts, and broadcasts.

MCP resources provide `summary`, full `scene`, and `preview.svg` for each drawing.
Tools carry accurate read-only/destructive annotations. No tool accepts filesystem
paths, arbitrary commands, raw scene replacement, or low-level element operations.

## Persistence and concurrency

Canonical drawings are portable `.excalidraw` JSON. Sidecars store identity and
monotonic SHA-256 revisions. Every accepted write snapshots history first and appends
an attributed event. Writes serialize per drawing. Stale semantic edits may rebase
when disjoint; overlapping edits return a compact conflict and retain both sources.

The browser keeps unsaved local edits during external updates and synchronizes after
save. Authenticated loopback WebSockets broadcast accepted changes. Selection state
is ephemeral and available only while the browser daemon is running.

## Installation and compatibility

`start.sh` installs locked dependencies, builds stale assets, registers a global
stdio entry with installed Codex and Claude Code CLIs, and launches the app. The MCP
entry runs `start.sh mcp` so the agent's working directory selects its drawing store.
`start.sh config json|claude|codex` prints configuration for other clients.

The server uses newline-delimited JSON-RPC and emits only protocol JSON on stdout.
It works headlessly when no UI is running and reconnects to a discovered daemon for
live updates when available.

## Non-goals

- Hosting drawings or credentials.
- Wrapping model APIs, OAuth, chats, approvals, worktrees, or provider sessions.
- Asking agents to generate or repair raw Excalidraw JSON.
- Replacing Excalidraw's human editing UI.

## Acceptance criteria

- One command launches a persistent local drawing workspace.
- Codex and Claude Code can discover the same MCP server without provider adapters.
- A logical two-node diagram with an edge is creatable in one tool call.
- `read_drawing` returns enough semantic structure to edit without reading raw scenes.
- Agent edits appear live in the browser and human edits are visible on the next read.
- Tool schemas remain compact, bounded, and independent of Excalidraw's raw schema.
- Builds, unit/integration tests, direct MCP framing, and isolated-browser smoke tests pass.
