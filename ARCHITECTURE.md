# Architecture

`apps/web` embeds Excalidraw and autosaves to the loopback server. `packages/server`
serves the app, authenticated drawing routes, selection state, and WebSocket updates.
`packages/storage` owns portable files, history, revisions, conflicts, and recovery.

`packages/mcp` exposes four semantic tools over newline-delimited stdio JSON-RPC.
Agents describe logical nodes and edges; `packages/core` translates them into stable
Excalidraw elements, groups, labels, arrows, and layouts. Full scenes and SVG previews
remain MCP resources when visual fidelity is needed.

The same MCP process works with or without the browser daemon. With a daemon it gets
live selection and broadcasts edits; without one it safely edits project files.
