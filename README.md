# Clawdraw

Use Node 24.5.0 and pnpm 11.25.0. Run `pnpm install --frozen-lockfile`,
`pnpm build`, then `pnpm start open --workspace /path/to/project`.
Keep the terminal running; Ctrl-C stops the local daemon. `pnpm test` runs
credential-free tests.

The browser provides drawing autosave, import/export, history and recoverable
deletion. Portable scenes live in `drawings/`; runtime data lives in `.clawdraw/`.
Export unsaved work before reloading after a conflict. See [SPEC.md](SPEC.md).

Managed Claude sessions require `ANTHROPIC_API_KEY` in the daemon environment
and the optional pinned Claude Agent SDK. Authentication is API-key-only;
Start with `pnpm start sessions start --provider
claude`; discover with `pnpm start sessions discover claude`. Import existing
sessions using `--provider-session-id <uuid>`. Resume, fork, interruption and
permissions preserve associations. Claude steering is unavailable.

Codex requires an installed CLI authenticated with `codex login`. The daemon uses
stable app-server with isolated processes, streaming, steering, interruption,
command/file approvals, discovery, resume and fork. Detection checks account state
without inference. Provider availability appears in the UI. Set
`CLAWDRAW_ADAPTERS=fake` for labeled deterministic simulators.

For external clients, `pnpm start adapter configure claude` (or `codex`) prints
MCP configuration; add the same `--workspace` option. Configuration files are
never modified. SVG previews approximate the canonical scene.

Optional billable smoke: set `CLAWDRAW_LIVE_CLAUDE=1` and run
`node --import tsx --test packages/adapters/claude.live.test.ts`.
