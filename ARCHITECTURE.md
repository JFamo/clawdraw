# Foundation decisions

- Pinned Node 24.5, React 19.1, Vite 6.3.5, Excalidraw 0.18.0.
- Core and protocol contain no UI or provider imports. Storage owns writes;
  HTTP and CLI share it. Excalidraw serialization stays in the browser.
- Canonical scenes embed image files. SHA-256 revisions have monotonic sequences.
  Snapshots precede canonical writes; sidecars commit the accepted revision.
  A mismatched/corrupt canonical file is quarantined and the committed snapshot restored.
- Stable filenames survive title changes. Delete moves files to local trash.
  History retention is unlimited for now. Ports are assigned by the OS.
- Full-scene stale writes are rejected. Element operations and live WebSocket
  synchronization belong to Milestone 2; agent sessions belong to later milestones.
