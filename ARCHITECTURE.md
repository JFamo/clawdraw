# Foundation decisions

- Pinned Node 24.5, React 19.1, Vite 6.3.5, Excalidraw 0.18.0.
- Core and protocol contain no UI or provider imports. Storage owns writes;
  HTTP and CLI share it. Excalidraw serialization stays in the browser.
- Canonical scenes embed image files. SHA-256 revisions have monotonic sequences.
  Snapshots precede canonical writes; sidecars commit the accepted revision.
  A mismatched/corrupt canonical file is quarantined and the committed snapshot restored.
- Stable filenames survive title changes. Delete moves files to local trash.
  History retention is unlimited for now. Ports are assigned by the OS.
- Full-scene stale writes are rejected; validated element operations rebase only
  disjoint changes against snapshots. Binding repairs count as element changes.
- Accepted writes append attributed JSONL events and broadcast `/api/events`.
  WebSockets use `clawdraw` plus the token as subprotocols; reconnecting clients
  fetch the latest scene. Dirty browsers retain local work on remote changes.
- Creation emits Excalidraw 0.18 portable defaults behind the stable operation
  API; browser restoration supplies UI state.
- Claude's optional SDK loads only on use. Each active session owns a query,
  cancellation and approval queue. The registry persists confirmed provider IDs
  before subsequent events; unstarted sessions keep a null ID. Resume and fork
  use official transcript APIs. MCP receives per-session attribution and the
  workspace root; drawing turns include semantic revisions, diffs and preview URIs.
