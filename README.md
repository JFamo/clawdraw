# Clawdraw

Local Excalidraw with a small, provider-neutral MCP server.

```sh
./start.sh /path/to/project
```

The launcher installs/builds when needed, registers `clawdraw` with installed
Codex and Claude Code CLIs, then opens the drawing app. Drawings autosave as
portable `drawings/*.excalidraw` files. No provider login, API key, or hosted
service is used.

Agents receive four tools: `list_drawings`, `read_drawing`, `create_drawing`, and
`edit_drawing`. They work with logical nodes and edges; Clawdraw owns Excalidraw
geometry, labels, bindings, layout, revisions, and live browser synchronization.

For another MCP client, print portable stdio configuration:

```sh
./start.sh config json
```

Run `CI=true pnpm test` for tests. See [SPEC.md](SPEC.md) for the contract and
[TROUBLESHOOTING.md](TROUBLESHOOTING.md) for common fixes.
