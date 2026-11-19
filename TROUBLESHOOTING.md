# Troubleshooting

Provider unavailable: run `claude auth login --claudeai` or `codex login`.
Clawdraw accepts subscription/account OAuth only; API and Console billing are
rejected. Restart after signing in. Fake mode is explicit:
`CLAWDRAW_ADAPTERS=fake pnpm start open`.
On macOS, `start.sh` can use the CLI bundled with Codex/ChatGPT Desktop even when
`codex` is not on the Terminal `PATH`.

Restart: keep `.clawdraw/sessions.json`; reconnect the session to resume its provider
conversation. Interrupted/failed sessions are independent of other sessions.

Corruption: invalid session registries are quarantined with a reported path. Keep
that file for recovery. Unsupported workspace versions require a compatible app;
configuration is preserved. Corrupt canonical drawings recover from history.
Invalid sidecars require restoration from backup. Never discard unsaved browser edits.

Cleanup: `pnpm start sessions close <id>`, then
`pnpm start sessions cleanup-worktree <id>`. Commit and merge changes first.
Cleanup keeps branches; Clawdraw never merges them automatically. Missing/pruned
worktrees are safe to clean again, but unregistered existing directories are refused.

Auto-send: toggle each attachment or run `pnpm start sessions auto-send <id>
<drawing-id>` (`--off` disables). Changes wait while busy; automatic review waves
visit each session once. Manual messages always remain explicit.

Stale lock: remove the reported lock only after every Clawdraw process stops.
