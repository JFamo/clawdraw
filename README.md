# Clawdraw

Node 24.5.0 and pnpm 11.25.0. Run `pnpm install`, `pnpm build`, then
`pnpm start open` (optionally `--workspace /path/to/project`). Keep the terminal
running; Ctrl-C stops the loopback daemon. `pnpm test` runs local storage/API tests.

The browser supports named drawings, autosave, import/export, duplicate, rename,
history restore, and recoverable deletion. Drawings are standard files in
`drawings/`; `.clawdraw/` contains snapshots, quarantine, and trash. Export unsaved
work before reloading after a save conflict. Agent adapters are not implemented.
After an unclean shutdown, remove `.clawdraw/write.lock` only after confirming
that no Clawdraw process is running. Repeated `open` commands reuse the daemon.

Headless access: `drawings get <id> [--semantic]`, `drawings changes <id> <from>`
and `drawings apply <id> <mutation.json|->` (all via `pnpm start`). A mutation
contains `baseRevision` and `operations`; see `packages/protocol/src/index.ts`.
CLI writes use the running daemon so open canvases update live. Stale operations
rebase only disjoint changes; conflicts return JSON with the current revision.
