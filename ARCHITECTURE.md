# Mirro System Architecture

This document describes the realtime collaboration architecture, PostgreSQL CRDT storage model, horizontal scaling mechanics, and key engineering trade-offs behind **Mirro**.

---

## High-Level System Diagram

```mermaid
flowchart LR
  subgraph Client["apps/web (React 19 + Vite + HTML5 Canvas)"]
    UI["Canvas Engine (DPR + Viewport Culling)"]
    YClient["Y.Doc + Y.UndoManager"]
    IDB["y-indexeddb (Offline Store)"]
    WSC["y-websocket Client"]
    SSE["EventSource (AI Progress)"]
    YClient <--> UI
    YClient <--> IDB
    YClient <--> WSC
  end

  subgraph Server["apps/server (Node.js + Express + ws)"]
    REST["REST API (Auth, RBAC, Versions, Comments, AI)"]
    WSS["WebSocket Server (/ws/:board_id)"]
    DocMgr["BoardDocManager (Y.Doc Cache + Write Queue)"]
    PubSub["RedisRealtimeBus (instanceId)"]
    AIBridge["AiServerBridge (BullMQ Producer + SSE)"]
    REST --> DocMgr
    WSS <--> DocMgr
    DocMgr <--> PubSub
    AIBridge <--> DocMgr
    REST --> AIBridge
  end

  subgraph Worker["apps/worker (BullMQ Consumer)"]
    BullW["BullMQ Worker (mirro-ai-jobs)"]
    AIProv["aiProvider (Gemini REST / Heuristic Fallback)"]
    BullW --> AIProv
  end

  PG[("PostgreSQL 16\n(Relational + BYTEA Snapshots/Updates)")]
  Redis[("Redis 7\n(Pub/Sub + BullMQ Queue)")]

  WSC <-->|"Binary y-protocols\nSync & Awareness"| WSS
  SSE <-->|"GET /ai/stream"| AIBridge
  DocMgr -->|"BYTEA Snapshots & Updates"| PG
  REST -->|"Users, RBAC, Comments, Jobs"| PG
  PubSub <-->|"mirro:board:*:sync|awareness"| Redis
  AIBridge <-->|"BullMQ + mirro:ai:apply|events"| Redis
  BullW <-->|"Job Queue + Pub/Sub"| Redis
  BullW -->|"Status & Progress Updates"| PG
```

---

## Data Model Summary (`apps/server/src/db/schema.sql`)

Mirro uses **10 PostgreSQL tables**:

| Table | Purpose |
| :--- | :--- |
| `users` | Registered accounts + `ai-facilitator@mirro.local` system author for AI critiques |
| `workspaces` | Top-level workspace containers owned by users |
| `boards` | Whiteboard metadata linked to a workspace |
| `board_members` | Authoritative server-side RBAC (`owner`, `editor`, `commenter`, `viewer`) |
| `share_links` | Expiring invite tokens scoped to a board and target role |
| `board_snapshots` | Compacted `Y.encodeStateAsUpdate` + `Y.encodeStateVector` (`BYTEA`) + `version` + optional `label` |
| `board_updates` | Append-only binary Yjs delta log (`BYTEA`) between snapshots |
| `comments` | Board & object-anchored threads (`object_id`, `mentions` JSONB, `resolved`) |
| `notifications` | User inbox alerts triggered by `@mentions` |
| `ai_jobs` | Async BullMQ job lifecycle (`status`, `progress`, `payload`, `result` JSONB, `error`) |

### `BYTEA` CRDT Storage (`board_snapshots` + `board_updates`)
- Every Yjs mutation emits a compact `Uint8Array` binary delta stored in `board_updates.update_blob` (`BYTEA`).
- Every `COMPACT_THRESHOLD` (`50`) updates, `BoardDocManager` atomically inserts a compacted full-state `BYTEA` snapshot into `board_snapshots` and deletes the folded `board_updates` rows.
- Cold hydration reads only the latest snapshot + any subsequent deltas. In local `test-sprint3.ts` runs (Windows host + local Docker PostgreSQL 16/Redis 7, after explicit `evictDoc()`), **2,000 mixed objects** hydrate and serialize over `GET /api/boards/:board_id/objects` in **~174–340 ms** (`< 2000 ms` budget).

### AI Job Undo Metadata (`ai_jobs.result.undoOps`)
When `AiServerBridge` applies an AI job's operations to a live `Y.Doc`, it records:
```json
{
  "provider": "gemini | fallback",
  "fallback_reason": "missing_api_key | null",
  "undone": false,
  "undoOps": {
    "createdIds": ["..."],
    "updatedBefore": { "<objectId>": { "...previousFields" } },
    "deletedBefore": {},
    "afterSnapshots": { "<objectId>": { "...postAiFields" } }
  },
  "operations": [ ... ]
}
```
On `POST /api/boards/:board_id/ai/jobs/:job_id/undo`, `BoardDocManager.undoAiOperations()` compares each live `Y.Doc` object against `afterSnapshots` so unaffected objects roll back cleanly while any object modified or deleted by another collaborator after the AI job ran is preserved and reported in `conflicts`. Repeated `/undo` calls return `alreadyUndone: true` idempotently.

---

## Key Engineering Trade-offs & Walkthrough Answers

### 1. How Yjs Resolves Concurrent Conflicts
- Every board stores objects inside a top-level `Y.Map('objects')`, where each object is a nested `Y.Map` keyed by `id`.
- Yjs assigns globally unique `(clientID, clock)` Lamport identifiers to every key write and deletion.
- When 6 concurrent WebSocket clients, an offline `y-indexeddb` client, and a REST eval hook mutate the same board simultaneously, Yjs merges non-overlapping key edits cleanly and resolves same-key conflicts deterministically (total order on `clientID`) so every replica converges to byte-identical state without distributed locks.

### 2. How Snapshot Compaction + Incremental Updates Work Without Losing Writes
- In `apps/server/src/crdt/docManager.ts`, `BoardDocManager` serializes all persistence writes per `board_id` onto an in-memory promise chain (`writeQueues`).
- When `doc.on('update')` fires, the `INSERT INTO board_updates ... RETURNING id` executes in order and returns the exact `insertedId`.
- Once `updateCounts` reaches `COMPACT_THRESHOLD` (`50`), `compactBoardLocked()` runs *inside that same serialized queue step*: it encodes `Y.encodeStateAsUpdate(doc)` and executes `INSERT INTO board_snapshots` + `DELETE FROM board_updates WHERE board_id = $1 AND id <= $2` inside a single PostgreSQL `BEGIN ... COMMIT` transaction. No concurrent update can slip in between encoding the snapshot and pruning old rows.

### 3. How Redis Pub/Sub Scales Across 2+ Server Instances Without Sync Loops or Duplicate DB Writes
- Each `apps/server` process creates a unique `instanceId` inside `RedisRealtimeBus` (`apps/server/src/realtime/redisPubSub.ts`) and subscribes to `mirro:board:*` (`:sync` and `:awareness`).
- **Loop & duplicate write prevention:**
  1. Incoming Redis messages whose `instanceId` matches the current process are dropped immediately.
  2. Messages from other instances are applied via `docManager.applyRemoteUpdate(boardId, bytes, 'redis-sync')`.
  3. `BoardDocManager` skips `INSERT INTO board_updates` when `origin === 'redis-sync'` (the originating instance already persisted it), and `wsServer.ts` skips re-publishing to Redis when `origin === 'redis-sync'`—while still broadcasting the binary Yjs update to local WebSocket clients.

### 4. Why Yjs Wire Updates Drop `origin` and How Server-Side `undoOps` Makes AI Edits Undoable for Everyone
- Yjs's binary sync protocol (`y-protocols/sync`) transmits CRDT state deltas, **not** local JavaScript transaction `origin` tags. Remote browsers receive updates with their `WebsocketProvider` instance as origin, so browser-local `Y.UndoManager` instances cannot undo server-applied AI edits.
- **Solution:** `AiServerBridge` validates AI payloads with `AiApplyMessageSchema` and applies mutations via `docManager.applyAiOperations()` inside `doc.transact(..., 'ai-facilitator')`, capturing `createdIds`, `updatedBefore`, and `afterSnapshots` in `ai_jobs.result.undoOps`. Calling `POST /api/boards/:board_id/ai/jobs/:job_id/undo` runs conflict detection against `afterSnapshots` and reverts unaffected objects in a single `doc.transact(..., 'ai-facilitator-undo')` transaction—preserving any newer human edits, returning `{ undone, revertedIds, conflicts, alreadyUndone }`, and syncing the rollback live to every connected browser and Redis instance.

### 5. HTML5 2D `<canvas>` with Viewport Culling vs. DOM/SVG Nodes
- **Why Canvas over DOM/SVG:** Rendering 2,000+ shapes, sticky notes, frames, connectors, and live remote cursors as React DOM or SVG nodes triggers expensive browser layout, style recalculation, and reconciliation overhead during pan and zoom.
- **How Mirro implements it:** `renderCanvas()` (`apps/web/src/canvas/renderer.ts`) scales the `<canvas>` backing buffer by `devicePixelRatio` (`ctx.setTransform(dpr, 0, 0, dpr, 0, 0)`), computes `getVisibleWorldBounds()` expanded by a `60 / camera.zoom` world-space margin (`paddedVisible`), and filters objects with `rectsIntersect()` before drawing (`frames` -> `connectors` -> `others`). Comment count badges, selection boxes, 8-point resize handles, and awareness cursors are drawn in screen space above the world layer.
- **Trade-off:** We give up native DOM text selection and accessibility per object and implement custom geometry hit-testing, wrapped-text rendering (`drawWrappedText`), and an inline `<textarea>` overlay for text editing—in exchange for smooth pan/zoom whose per-frame draw cost scales with *visible* objects rather than total board size.
