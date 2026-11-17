# Foundation decisions

- Pinned: Node 24.5, React 19.1, Vite 6.3.5, Excalidraw 0.18.0.
- Core/protocol exclude provider/UI imports. Storage owns writes shared by
  HTTP, CLI and MCP; Excalidraw serialization stays in the browser.
- Portable scenes embed images. Revisions combine monotonic sequences and SHA-256
  hashes. Snapshots precede canonical writes; sidecars commit revisions. Corrupt
  scenes are quarantined and restored.
- Filenames survive renames. Deletion moves files to local trash; history is
  unlimited. Stale scenes fail; operations rebase disjoint changes.
- Accepted writes append attributed JSONL events and broadcast authenticated
  WebSockets. Reconnecting browsers refresh; dirty tabs retain edits.
- Claude's optional SDK loads lazily with explicit API-key authentication. Each
  active session owns its query, cancellation and approvals. Confirmed provider
  IDs persist before subsequent events; unstarted sessions keep null IDs.
- Official APIs handle resume/fork. Workspace/user settings and external
  MCP configuration are disabled. Clawdraw injects MCP attribution
  and drawing revisions, semantic summaries, diffs and preview URIs.
- Approval logs omit tool arguments. Provider metadata identifies real, fake and
  unavailable adapters. Worktree provisioning and real Codex remain deferred.

Contracts: [SPEC.md](SPEC.md).
