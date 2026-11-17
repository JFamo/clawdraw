# Clawdraw

Node 24.5.0 and pnpm 11.25.0. Run `pnpm install`, `pnpm build`, then
`pnpm start open` (optionally `--workspace /path/to/project`). Keep the terminal
running; Ctrl-C stops the loopback daemon. `pnpm test` runs local storage/API tests.

The browser supports autosave, import/export, duplicate, rename, history restore,
and recoverable deletion. Portable drawings live in `drawings/`; runtime history,
quarantine and trash live in `.clawdraw/`. Export unsaved work before reloading
after a conflict. Remove stale locks only when no Clawdraw process is running.

Headless access: `drawings get <id> [--semantic]`, `drawings changes <id> <from>`
and `drawings apply <id> <mutation.json|->` (all via `pnpm start`). A mutation
contains `baseRevision` and `operations`; see `packages/protocol/src/index.ts`.
CLI writes use the running daemon so open canvases update live. Stale operations
rebase only disjoint changes; conflicts return JSON with the current revision.

`pnpm start mcp --workspace /path/to/project` starts the vendor-neutral stdio MCP
server. For clients, print `pnpm start adapter configure claude` (JSON) or
`pnpm start adapter configure codex` (TOML), with the same workspace option.
Copy the output into the client's MCP configuration; no files or secrets are
modified. Configuration follows [Codex MCP docs](https://developers.openai.com/codex/mcp/).

Tools expose full/semantic scenes, diffs, validated writes, exports and revision
waiting. Resources include `clawdraw://drawings/{id}/preview.svg`. SVG previews
approximate geometry/text; images are placeholders and hand-drawn styling is
omitted. Canonical JSON retains full fidelity. Set `CLAWDRAW_SESSION_ID`,
`CLAWDRAW_PROVIDER` and `CLAWDRAW_PROVIDER_SESSION_ID` for attribution; otherwise
writes use `external-anonymous`.

Managed Claude sessions use the optional, pinned Claude Agent SDK. Set
`ANTHROPIC_API_KEY` before starting the daemon. Use `pnpm start sessions start
--provider claude`, `sessions discover claude`, or import with
`sessions start --provider claude --provider-session-id <uuid>`.
Resume, permissions, interruption, forks and concurrent sessions preserve local
Claude transcripts and drawing attachments. Workspace/user hooks and MCP config
are disabled; Clawdraw injects its own MCP server. Permissions require user
decisions; steering and structured question forms are unavailable.

Set `CLAWDRAW_ADAPTERS=fake` before daemon startup for deterministic development
sessions (including simulated Codex). Codex's real adapter remains deferred.
Credential-free tests mock the SDK; opt into a billable live smoke with
`CLAWDRAW_LIVE_CLAUDE=1 node --import tsx --test packages/adapters/claude.live.test.ts`.
