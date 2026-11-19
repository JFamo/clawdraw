# Clawdraw

Use Node 24.5 and run `./start.sh /path/to/project`. It installs, opens vendor
OAuth login when needed, and launches the app. Keep the terminal running.
`pnpm test` runs credential-free tests.

Drawings autosave to portable `drawings/*.excalidraw`; `.clawdraw/` holds local
history and session mappings. Export unsaved edits before reloading after conflicts.

Provider access is OAuth-only; API keys are rejected and never stored. Claude
requires `claude auth login --claudeai` and the optional Agent SDK. Codex requires
`codex login` using ChatGPT. Real adapters preserve provider approvals.
`CLAWDRAW_ADAPTERS=fake` enables labeled simulators.
`pnpm start adapter configure claude` (or `codex`) prints external MCP configuration.

Choose an isolated Git worktree when starting concurrent coding sessions. Worktrees
require a committed repository and root cwd. Close a session, merge its commits,
then explicitly clean its worktree. Dirty/unmerged worktrees are refused; branches
remain. Forget requires cleanup first.

Each attachment can opt into “Auto-send after idle” (default off). Changes coalesce;
each session receives at most one review per change wave, preventing feedback loops.

See [troubleshooting](TROUBLESHOOTING.md), [architecture](ARCHITECTURE.md), and [SPEC.md](SPEC.md).
