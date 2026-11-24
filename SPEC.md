# Clawdraw Project Specification

Status: Implemented baseline; OAuth provider smoke tests remain opt-in
Last updated: 2026-11-18

## 1. Summary

Clawdraw is a local-first application for using Excalidraw as a persistent visual workspace alongside AI coding tools. A user can open a local browser, create and edit drawings, discuss a drawing with one or more Claude Code or Codex sessions, ask those sessions to implement code, allow them to update the drawing, and continue iterating without losing either the drawing or conversation context.

The project will be built in two layers:

1. A vendor-neutral drawing application and persistence service.
2. Tool-specific adapters for controlling Claude Code and Codex sessions.

The drawing core must remain independent of both vendors. Claude Code and Codex will use the same drawing protocol and MCP server rather than receiving separate drawing implementations.

## 2. Product goals

Clawdraw must provide:

- A command that starts the local service and opens Excalidraw in the user's browser.
- A persistent collection of named drawings stored in a portable format.
- Reliable autosave, reload, history, import, export, and recovery.
- Programmatic, revision-aware access to drawings for AI coding tools.
- A way for an agent to inspect both the visual rendering and semantic contents of a drawing.
- A safe operation API through which agents can update drawings without editing raw Excalidraw JSON.
- Concurrent control of multiple Claude Code and Codex sessions.
- The ability to start new sessions and discover, resume, message, interrupt, approve, fork, archive, or otherwise control existing sessions when the vendor supports the operation.
- Flexible drawing assignment: sessions may share a drawing, use their own drawings, or attach to several drawings.
- Persistent associations between projects, drawings, sessions, working directories, and vendor session IDs.
- A visible, understandable record of which human or agent session changed a drawing.

## 3. Non-goals for the first release

- Internet-hosted accounts or a multi-tenant SaaS service.
- Reimplementing or forking the full Excalidraw application.
- Depending on Excalidraw+ for local persistence.
- Real-time multi-human collaboration using Excalidraw's hosted collaboration stack.
- Silently sending every pointer movement or intermediate brush stroke to a model.
- Allowing models to overwrite canonical drawing files without validation or revision checks.
- Normalizing all vendor behavior to the lowest common denominator. Adapter capabilities will be explicit.

## 4. Research basis

### 4.1 Excalidraw

The application will embed the `@excalidraw/excalidraw` React package rather than fork the main application. The official package documentation requires importing its CSS, rendering it client-side, and giving its container a non-zero height:

- <https://github.com/excalidraw/excalidraw/blob/master/packages/excalidraw/README.md>

The integration API supports asynchronous `initialData`, an imperative API for scene updates, and an `onChange` callback that supplies elements, application state, and binary files:

- <https://github.com/excalidraw/excalidraw/blob/master/dev-docs/docs/%40excalidraw/excalidraw/api/props/props.mdx>

The standard `.excalidraw` format is plaintext JSON containing `elements`, `appState`, and image `files`:

- <https://github.com/excalidraw/excalidraw/blob/master/dev-docs/docs/codebase/json-schema.mdx>

Excalidraw provides a simplified element skeleton API for programmatic element creation, but the API is beta. Clawdraw will hide it behind a stable internal operation schema:

- <https://github.com/excalidraw/excalidraw/blob/master/dev-docs/docs/%40excalidraw/excalidraw/api/excalidraw-element-skeleton.mdx>

### 4.2 Claude Code

The Claude Agent SDK exposes the Claude Code agent loop through TypeScript and Python, including built-in coding tools, permissions, hooks, MCP, streaming, and persistent sessions:

- <https://code.claude.com/docs/en/agent-sdk/overview>
- <https://code.claude.com/docs/en/agent-sdk/sessions>
- <https://code.claude.com/docs/en/agent-sdk/mcp>

Claude sessions preserve conversation context but not filesystem snapshots. Clawdraw must therefore store the association to a session while code state remains in the chosen working directory or worktree.

### 4.3 Codex

The Codex SDK can start, continue, and resume local Codex threads. Codex app-server is the appropriate integration surface for a custom client that needs authentication, conversation history, streaming events, approvals, steering, and interruption:

- <https://developers.openai.com/codex/codex-sdk>
- <https://developers.openai.com/codex/app-server>

The former Codex MCP-server mode has been removed. Clawdraw will be an MCP server consumed by Codex; it will not run Codex as an MCP server:

- <https://developers.openai.com/codex/codex-sdk>
- <https://developers.openai.com/codex/extend/mcp>

## 5. Guiding design decisions

### 5.1 Local-first browser application

The first release will be a browser application backed by a local Node.js service. It will not require Electron. The service will bind only to loopback, serve the frontend, own filesystem persistence, and open the browser when launched.

### 5.2 Standard files as the source of truth

The canonical drawing will be a standard `.excalidraw` file. This keeps drawings portable, readable by other Excalidraw installations, and optionally suitable for version control.

### 5.3 One drawing core, multiple integrations

The browser, CLI, MCP server, Claude adapter, and Codex adapter must call the same drawing service. No integration may implement independent persistence or mutation rules.

### 5.4 Explicit revision transfer

Saving a drawing does not automatically place it in a model's context. When a user messages a session, Clawdraw will attach the current drawing revision, recent semantic changes, and a visual preview. The UI will show whether a session has seen the latest revision.

### 5.5 Many-to-many session and drawing relationships

A session can have zero, one, or several attached drawings. A drawing can be attached to zero, one, or several sessions. This supports all of the following:

- A Claude session and a Codex session collaborating through one shared architecture drawing.
- Several sessions using the same drawing for different implementation tasks.
- Each session having a private scratch drawing.
- A primary design drawing shared by all sessions plus individual scratch drawings.
- Reassigning an existing session to a different drawing without discarding its conversation.

## 6. Proposed repository structure

The implementation should use a pnpm workspace with strict TypeScript.

```text
apps/
  web/                         React + Vite browser application
  cli/                         clawdraw open/list/export/session/mcp
packages/
  core/                        Drawing and session domain models
  storage/                     Atomic filesystem persistence
  server/                      Loopback HTTP and WebSocket service
  protocol/                    Shared schemas, operations, and events
  mcp/                         Vendor-neutral MCP server
  adapters/
    core/                      Adapter contract and capability model
    claude/                    Claude Agent SDK implementation
    codex/                     Codex app-server implementation
  testkit/                     Fixtures, fake adapters, scene builders
```

Dependency direction must flow inward:

```text
web / cli / mcp / adapters
             |
             v
      protocol + core
             |
             v
          storage
```

`core`, `storage`, and `protocol` must not import either vendor SDK.

## 7. Local storage layout

```text
clawdraw.json
drawings/
  architecture.excalidraw
  architecture.clawdraw.json
  api-flow.excalidraw
  api-flow.clawdraw.json
.clawdraw/
  history/<drawing-id>/<revision>.excalidraw
  previews/<drawing-id>/<revision>.png
  events/drawings.jsonl
  sessions.json
  locks/
```

Rules:

- `drawings/*.excalidraw` are canonical and portable.
- Sidecars contain stable IDs, titles, current revision, timestamps, and optional code references.
- History, previews, session mappings, and locks are local runtime data and gitignored by default.
- Image data remains in the canonical `files` field so the drawing is portable.
- Saves use a temporary file followed by an atomic rename.
- Every accepted write creates a content hash and monotonic revision sequence.
- Full revision snapshots are acceptable initially. Delta compression is deferred.
- Corrupt writes are quarantined and the last known good revision remains recoverable.

## 8. Domain model

### 8.1 Drawing

```ts
interface DrawingRecord {
  id: string;
  slug: string;
  title: string;
  revision: string;
  revisionSequence: number;
  createdAt: string;
  updatedAt: string;
  canonicalPath: string;
}
```

### 8.2 Agent session

```ts
type AgentProvider = "claude" | "codex";

type SessionStatus =
  | "starting"
  | "idle"
  | "running"
  | "awaiting_approval"
  | "interrupted"
  | "failed"
  | "closed"
  | "unavailable";

interface AgentSessionRecord {
  id: string;                  // Clawdraw-owned ID
  provider: AgentProvider;
  providerSessionId: string;   // Opaque Claude session or Codex thread ID
  title: string;
  cwd: string;
  workspaceMode: "shared" | "worktree";
  status: SessionStatus;
  capabilities: SessionCapabilities;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string;
}
```

### 8.3 Drawing attachment

```ts
interface SessionDrawingAttachment {
  sessionId: string;
  drawingId: string;
  role: "primary" | "reference" | "scratch";
  access: "read" | "write";
  lastSentRevision: string | null;
  attachedAt: string;
}
```

Attachments are persisted independently from vendor transcripts so they survive application restarts and vendor upgrades.

### 8.4 Drawing event

Every accepted drawing change records:

- Drawing ID and new revision.
- Parent revision.
- Source type: `human`, `session`, `cli`, `import`, or `filesystem`.
- Clawdraw session ID when the source is an agent.
- Provider and opaque provider session ID when available.
- Mutation ID and timestamp.
- IDs of elements added, updated, or deleted.

The event log must not store hidden model reasoning.

## 9. Core drawing lifecycle

1. `clawdraw open [drawing]` starts or connects to the local daemon.
2. The daemon binds to `127.0.0.1`, validates the workspace, and opens the browser.
3. The browser loads the requested scene using Excalidraw `initialData`.
4. Excalidraw `onChange` is debounced and sends elements, application state, and binary files to the daemon.
5. The daemon validates the scene, serializes the write for that drawing, and atomically persists a new revision.
6. The daemon broadcasts the accepted revision to all connected browser tabs and interested sessions.
7. Agent or CLI mutations are applied through the same service and appear in open browsers without a refresh.
8. The browser recognizes remotely applied mutations so they do not create save loops.

## 10. Drawing operation protocol

Agents should not directly rewrite raw element arrays. Clawdraw will expose a stable set of validated operations:

- `add_shape`
- `add_text`
- `connect`
- `update_element`
- `move_elements`
- `delete_element`
- `group_elements`
- `set_drawing_properties`
- `replace_scene`, restricted to import and recovery workflows

Every mutation must include:

```ts
interface DrawingMutation {
  drawingId: string;
  baseRevision: string;
  operations: DrawingOperation[];
  clientMutationId: string;
  sourceSessionId?: string;
}
```

The core will:

- Validate operation schemas.
- Translate creation operations through the pinned Excalidraw integration.
- Preserve unknown Excalidraw fields during updates.
- Preserve IDs and repair bindings where possible.
- Store semantic identifiers under namespaced `customData.clawdraw` metadata.
- Reject stale or invalid mutations without modifying the canonical file.

## 11. Shared drawing concurrency

Multiple sessions may read and update one drawing concurrently. Shared access must not degrade to last-writer-wins.

Rules:

1. Writes are serialized per drawing, but independent drawings can be written concurrently.
2. Every write includes `baseRevision`.
3. A write whose base matches the current revision is applied normally.
4. A stale write is automatically rebased only when its operations touch elements unchanged since the base revision.
5. If the same element or drawing property changed, the write returns a structured conflict.
6. The originating session receives the current revision, conflicting element IDs, and a compact diff so it can refresh and retry.
7. The UI shows the source session for each accepted agent change.
8. Human edits use the same revision rules; agent changes may never silently overwrite unsaved human work.

An optional per-drawing write lease can later be added for long agent transformations, but it is not the default because it would impede collaboration.

## 12. MCP interface

Clawdraw will expose one local MCP server usable by both Claude Code and Codex.

### 12.1 Tools

- `list_drawings`
- `get_drawing`
- `get_drawing_changes`
- `get_selection`
- `create_drawing`
- `apply_operations`
- `export_drawing`
- `wait_for_revision`
- `list_attached_sessions`

### 12.2 Resources

```text
clawdraw://drawings/{id}/summary
clawdraw://drawings/{id}/scene
clawdraw://drawings/{id}/preview.png
clawdraw://drawings/{id}/changes?from={revision}
```

Each drawing is available as:

- A compact semantic scene graph for reasoning.
- Standard `.excalidraw` JSON for full fidelity.
- A rendered PNG or SVG for visual interpretation.
- An element-level diff between revisions.

Adapter-launched MCP processes will receive `CLAWDRAW_SESSION_ID`, allowing tool calls to be attributed to the correct session. An externally configured MCP client without this identifier remains usable but is attributed to an anonymous external session unless the caller supplies an allowed session ID.

## 13. Multi-session manager

The session manager is a first-class subsystem, not a property of the chat sidebar.

### 13.1 Required operations

The application and CLI must support:

- List all known sessions across Claude and Codex.
- Inspect provider, title, status, working directory, attached drawings, and last activity.
- Start a new session.
- Import or register an existing provider session/thread by ID when supported.
- Resume an idle session after restarting Clawdraw.
- Send a message to an idle session.
- Queue or steer input to a running session when the adapter supports it.
- Interrupt a running session.
- Approve or deny a pending action.
- Fork a session while preserving the original.
- Rename a session locally.
- Attach or detach drawings without destroying the conversation.
- Change a drawing attachment between read and write access.
- Archive, close, or forget a session without deleting drawings.
- Reconnect to provider sessions whose backing process exited.

### 13.2 Concurrent execution

- Several Claude sessions, several Codex sessions, or a mixture may run simultaneously.
- Each session has its own event stream, cancellation token, approval queue, and adapter process or logical connection.
- A failure in one session must not stop other sessions or the drawing daemon.
- The session manager must apply configurable global and per-provider concurrency limits.
- Events must be tagged with Clawdraw session ID before being sent to the UI.
- The UI must allow switching between sessions without disconnecting them.
- The UI must present a combined activity view and individual session timelines.

### 13.3 Working directory isolation

Drawing sharing and code workspace sharing are separate decisions.

- `shared` mode allows multiple sessions to operate in the same working directory and warns about code conflicts.
- `worktree` mode assigns a distinct Git worktree to a session and is the recommended default when multiple sessions can write code concurrently.
- Drawing attachments work identically in either mode.
- Clawdraw must not automatically merge code produced in separate worktrees in the first release.

## 14. Adapter contract

Adapters expose capabilities because Claude and Codex do not support identical lifecycle operations.

```ts
interface SessionCapabilities {
  resume: boolean;
  fork: boolean;
  streaming: boolean;
  steerWhileRunning: boolean;
  interrupt: boolean;
  approvals: boolean;
  structuredEvents: boolean;
  mcp: boolean;
}

interface CodingAgentAdapter {
  readonly provider: AgentProvider;

  detect(): Promise<AdapterAvailability>;
  listExistingSessions(request: ListSessionsRequest): Promise<ProviderSession[]>;
  start(request: StartSessionRequest): Promise<ProviderSession>;
  connect(providerSessionId: string, request: ConnectRequest): Promise<SessionConnection>;
  send(session: SessionConnection, request: SendMessageRequest): AsyncIterable<SessionEvent>;
  steer?(session: SessionConnection, request: SendMessageRequest): Promise<void>;
  interrupt(session: SessionConnection): Promise<void>;
  respondToApproval(session: SessionConnection, response: ApprovalResponse): Promise<void>;
  fork?(session: SessionConnection, request: ForkRequest): Promise<ProviderSession>;
  close(session: SessionConnection): Promise<void>;
}
```

Unsupported operations must return a capability error rather than pretending to succeed.

### 14.1 Claude adapter

Use `@anthropic-ai/claude-agent-sdk` with:

- Claude.ai subscription OAuth only; Console/API-key and cloud-provider authentication are rejected.
- Credentials remain in Claude Code's vendor-owned login store; Clawdraw never reads or stores tokens.
- One SDK query/client lifecycle per active Clawdraw session.
- Captured session IDs for resume and fork.
- MCP configuration pointing to Clawdraw.
- Streaming messages and tool activity.
- Permission callbacks surfaced as UI approval requests.
- Project working directory or assigned worktree.

### 14.2 Codex adapter

Use Codex app-server with:

- ChatGPT account OAuth only; `account/read` must reject API-key accounts before any thread operation.
- Inherit the user's Codex approval, sandbox, permission-profile, and project-trust settings rather than overriding them.
- Register Clawdraw as a safety-annotated local Codex MCP server without weakening user approvals, and allow persistent threads to open in Codex Desktop.
- One initialized app-server connection capable of managing multiple Codex threads, unless isolation testing requires separate processes.
- `thread/start`, `thread/resume`, and `thread/fork` for lifecycle control.
- `turn/start` for messages and `turn/steer` where appropriate.
- Streamed item and turn notifications tagged to their thread.
- Coalesce streaming text deltas into one rendered assistant message per uninterrupted response segment.
- `turn/interrupt` and server approval requests surfaced in the UI.
- Per-thread working directory and sandbox policy.

The simpler Codex SDK may be offered later for bounded background jobs but is not the primary embedded-client integration.

## 15. User experience

### 15.1 Main layout

- Drawing navigator.
- Excalidraw canvas.
- Session navigator showing all Claude and Codex sessions.
- Active session conversation and activity panel.
- Drawing attachment picker for each session.
- Global activity/approval tray.

### 15.2 Drawing awareness

Each session attachment displays:

- Current drawing revision.
- Last revision sent to that session.
- Whether the session has unseen drawing changes.
- Read or write access.
- Whether another session changed the drawing since the last turn.

When a message is sent, Clawdraw packages:

- User text.
- IDs and roles of attached drawings.
- Current revision of each drawing.
- Semantic summary and recent changes.
- Preview image when supported or requested.
- Instructions for querying full details through MCP.

### 15.3 Typical shared-drawing workflow

1. The user opens an architecture drawing.
2. The user starts one Claude session and one Codex session.
3. Both sessions are attached to the architecture drawing with write access.
4. The user asks Claude to analyze the design and Codex to implement one component.
5. Both run concurrently and can query the same drawing.
6. Codex updates the implementation-status elements through MCP.
7. Claude receives or queries the new revision before attempting its own drawing update.
8. If both modify the same element, the second mutation receives a conflict and must retry from the latest revision.
9. The user can interrupt, redirect, detach, or resume either session independently.

### 15.4 Typical private-drawing workflow

1. The user creates two sessions.
2. Each session receives its own scratch drawing.
3. Both sessions run concurrently without drawing conflicts.
4. The user later attaches both sessions to a shared design drawing as a read-only reference.

## 16. Local API outline

Representative endpoints; exact naming may change during the contract spike.

```text
GET    /api/drawings
POST   /api/drawings
GET    /api/drawings/:id
PUT    /api/drawings/:id
GET    /api/drawings/:id/changes
POST   /api/drawings/:id/operations
GET    /api/drawings/:id/export

GET    /api/sessions
POST   /api/sessions
GET    /api/sessions/:id
POST   /api/sessions/:id/connect
POST   /api/sessions/:id/messages
POST   /api/sessions/:id/steer
POST   /api/sessions/:id/interrupt
POST   /api/sessions/:id/approvals/:approvalId
POST   /api/sessions/:id/fork
POST   /api/sessions/:id/drawings
DELETE /api/sessions/:id/drawings/:drawingId
POST   /api/sessions/:id/archive

WS     /api/events
```

The WebSocket event envelope must include `eventId`, `timestamp`, `type`, and applicable drawing, session, turn, and provider IDs.

## 17. CLI outline

```text
clawdraw open [drawing]
clawdraw drawings list
clawdraw drawings create <name>
clawdraw drawings export <id> --format png|svg|excalidraw

clawdraw sessions list
clawdraw sessions start --provider claude|codex [--drawing <id>]
clawdraw sessions connect <session-id>
clawdraw sessions send <session-id> <message>
clawdraw sessions interrupt <session-id>
clawdraw sessions attach <session-id> <drawing-id> [--read-only]
clawdraw sessions detach <session-id> <drawing-id>
clawdraw sessions fork <session-id>

clawdraw adapter configure claude|codex
clawdraw mcp
```

## 18. Security and safety

- Bind only to `127.0.0.1` by default.
- Enforce strict Origin checks and CSRF protection.
- Generate an ephemeral browser connection token.
- Allow filesystem access only inside configured workspace roots.
- Do not expose arbitrary path arguments through MCP tools.
- Keep provider credentials out of repository files and logs.
- Require vendor-owned subscription/account OAuth; reject API-key authentication at launcher, availability, and connection boundaries.
- Do not persist approval tokens.
- Redact secrets from command and tool event displays where possible.
- Treat rendered embeds and external URLs as untrusted.
- Require explicit approval before changing sandbox or filesystem permissions.
- Preserve vendor approval semantics instead of automatically accepting actions.

## 19. Testing strategy

### Unit tests

- Drawing schema validation and restoration.
- Atomic storage and recovery.
- Revision generation and semantic diffs.
- Operation validation and conflict detection.
- Session/drawing attachment rules.
- Adapter capability enforcement.

### Integration tests

- Browser save and reload, including images.
- External operation appearing in an open browser.
- Two sessions safely updating different elements in one drawing.
- Conflicting updates to the same element.
- Multiple sessions running concurrently without event cross-talk.
- Restarting Clawdraw and reconnecting to existing sessions.
- Interrupting one session without affecting another.
- Shared and worktree workspace modes.

### Adapter contract tests

- A fake deterministic adapter will exercise the complete lifecycle.
- Recorded Claude and Codex event fixtures will test event normalization.
- Credentialed end-to-end smoke tests will be opt-in and excluded from normal CI.

### Browser tests

Use Playwright for:

- Launch and first drawing creation.
- Autosave status.
- Reload and recovery.
- Multi-tab stale-write handling.
- Session switching while background sessions remain active.
- Approval handling.
- Shared-drawing revision indicators.

## 20. Delivery milestones

### Milestone 0: Contract spike

- Pin the Node.js, React, Vite, and stable Excalidraw versions.
- Verify draw, `onChange`, save, reload, images, and imperative external updates.
- Define JSON schemas for drawing records, revisions, events, and operations.
- Record architecture decisions.

Exit criterion: a drawing with text, bindings, and images survives browser and daemon restarts.

### Milestone 1: Local drawing application

- Implement workspace setup, CLI launcher, daemon, and browser application.
- Add create, list, rename, duplicate, delete, import, and export.
- Add autosave, revision history, recovery, and save status.

Exit criterion: `clawdraw open` is a reliable standalone local drawing tool.

### Milestone 2: Programmatic drawing core

- Implement stable drawing operations.
- Add semantic scene projection and revision diffs.
- Add WebSocket updates and optimistic concurrency.
- Add headless CLI access.

Exit criterion: an external process can safely update an open drawing without editing raw JSON.

### Milestone 3: Vendor-neutral MCP

- Implement tools and resources.
- Add visual previews and semantic summaries.
- Add session attribution and revision-aware writes.
- Generate Claude Code and Codex configuration.

Exit criterion: independently launched Claude Code and Codex sessions can read and modify drawings.

### Milestone 4: Multi-session manager

- Implement the session registry, lifecycle state machine, attachment model, event routing, concurrency limits, and fake adapter.
- Build session navigation and the global activity/approval tray.
- Support multiple simultaneous fake sessions sharing and separating drawings.

Exit criterion: the UI can reliably manage concurrent simulated sessions before vendor complexity is introduced.

### Milestone 5: Claude adapter

- Start, discover, connect, resume, message, interrupt, approve, and fork Claude sessions where supported.
- Persist Claude session mappings.
- Stream activity into the correct UI timeline.
- Inject Clawdraw MCP and drawing revision context.

Exit criterion: multiple Claude sessions can run concurrently with shared or private drawings and survive a Clawdraw restart.

### Milestone 6: Codex adapter

- Integrate Codex app-server.
- Start, list, resume, fork, message, steer, interrupt, and approve Codex threads.
- Persist thread mappings and route all events by thread ID.
- Inject Clawdraw MCP and drawing revision context.

Exit criterion: Claude and Codex sessions can run together and independently against shared or private drawings.

### Milestone 7: Hardening

- Complete security controls, corruption recovery, adapter failure isolation, and upgrade testing.
- Add worktree provisioning and cleanup.
- Add opt-in auto-send-after-idle behavior.
- Document setup and troubleshooting.

Exit criterion: all acceptance scenarios below pass on supported platforms.

## 21. Acceptance criteria

### Core application

- One command launches the local service and opens the application.
- Multiple named drawings persist across restarts.
- Shapes, text, bindings, images, and relevant application state survive save and reload.
- Canonical files remain valid standard `.excalidraw` files.
- External changes appear in open browsers without refresh.
- Stale writes never silently overwrite newer work.

### Multi-session behavior

- At least two Claude sessions can be active simultaneously.
- At least two Codex sessions can be active simultaneously.
- Claude and Codex sessions can run simultaneously.
- Sessions can share one drawing with revision-aware conflict handling.
- Sessions can each use a private drawing.
- A session can attach to multiple drawings with independent access levels.
- The user can start a new session and control an existing session after restarting Clawdraw.
- Interrupting, closing, or failing one session does not interrupt any other session.
- Events, approvals, messages, and drawing changes are attributed to the correct session.

### Iteration workflow

- A user can draw, message a selected session, and know which drawing revision was sent.
- The session can inspect semantic drawing data and a rendered preview.
- The session can implement code in its assigned workspace.
- The session can update the drawing through validated operations.
- The drawing update appears live and records the originating session.
- The conversation can continue in the same provider session after application restart.

## 22. Deferred decisions

The contract spike should resolve:

- Exact stable Excalidraw version and export API supported by that version.
- Default port selection and daemon discovery mechanism.
- Whether canonical drawings live in `drawings/` or a configurable directory by default.
- History retention and garbage collection policy.
- Default global and per-provider concurrency limits.
- Whether session transcript rendering uses normalized events only or also reads vendor history APIs.
- Worktree naming and cleanup policy.
- Initial support matrix for macOS, Linux, and Windows.

These decisions must not alter the core separation between drawings, sessions, and vendor adapters.
