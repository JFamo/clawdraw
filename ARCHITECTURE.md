# Foundation decisions

Pinned: Node 24.5, React 19.1, Vite 6.3.5, Excalidraw 0.18.0.
Core/protocol exclude vendor imports. HTTP, CLI and MCP share storage and validated
operations. Portable scenes embed images; monotonic revisions include SHA-256.
Snapshots precede canonical writes. Corruption is quarantined; deletion uses trash.
Stale operations rebase only disjoint changes. Accepted writes append attributed
events and broadcast authenticated WebSockets. Dirty browsers retain edits.

Claude uses the optional SDK with explicit API-key authentication and isolated
queries. Provider IDs and drawing associations persist independently.

Codex uses [stable app-server](https://developers.openai.com/codex/app-server)
newline RPC and initialize/initialized. Bootstrap processes create threads; each
managed session owns an attributed child that resumes its thread. Stable thread
config injects `mcp_servers.clawdraw` with explicit environment attribution. Forks
resume in separate children. Both adapters send revisions, semantic summaries,
diffs and preview URIs. Command/file approvals support single-action accept/decline;
logs omit arguments. Hidden reasoning and command output are discarded.

Bounded RPC lines, requests and event queues, startup/shutdown timeouts, and owned
child cleanup isolate failures. Availability distinguishes real/fake providers.
Worktree provisioning remains deferred. Contracts: [SPEC.md](SPEC.md).
