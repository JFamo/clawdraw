# Foundation decisions

Pinned: Node 24.5, React 19.1, Vite 6.3.5, Excalidraw 0.18.0.
Core/protocol exclude vendor imports. HTTP, CLI and MCP share storage and validated
operations. Portable scenes embed images; monotonic revisions include SHA-256.
Snapshots precede canonical writes. Corruption is quarantined; deletion uses trash.
Stale operations rebase only disjoint changes. Accepted writes append attributed
events and broadcast authenticated WebSockets. Dirty browsers retain edits.

Claude uses the optional SDK with verified Claude.ai subscription OAuth and
isolated queries. Codex app-server must report a ChatGPT account. Both adapters
strip API-key variables and recheck authentication at runtime; Clawdraw stores no
provider credentials. Provider IDs and drawing associations persist independently.

Codex uses stable app-server newline RPC. Each session owns an attributed child.
Thread configuration injects a safety-annotated local Clawdraw MCP without overriding
user trust settings; global registration recognizes Codex thread IDs. Persistent
threads can open in Codex Desktop. Forks use separate children. Both adapters send
revisions, summaries, diffs and previews. Approvals support single-action
accept/decline; logs omit arguments, hidden reasoning and command output.

Bounded RPC lines, requests and event queues, timeouts, and owned
child cleanup isolate failures. Availability distinguishes real/fake providers.
Worktrees use argv-only Git under validated `.clawdraw/worktrees/` paths, unique
branches, persisted cwd, and explicit non-forced cleanup retaining branches.
Opt-in attachment notifications debounce changes, wait for idle, name exact
revisions, suppress self-echo, and bound automatic review propagation per wave.
Contracts: [SPEC.md](SPEC.md).
