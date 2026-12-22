# Mirro — Realtime Collaborative Whiteboard with AI Facilitator

**Mirro** is a production-oriented, realtime collaborative whiteboard engineered around conflict-free replicated data types (**Yjs CRDT**), a high-throughput HTML5 2D canvas with viewport culling, PostgreSQL `BYTEA` snapshot compaction, **Redis Pub/Sub** horizontal scaling, and an asynchronous **BullMQ AI Facilitator** worker powered by Gemini (with deterministic heuristic fallbacks).

---

## Quick Local Setup

### Prerequisites
- **Node.js 24+** & **npm 11+** (uses npm workspaces)
- **Docker Desktop** (for PostgreSQL 16 and Redis 7)

### 1. Start Infrastructure & Install Dependencies
```bash
docker compose up -d
npm install
cp .env.example .env
```

### 2. Apply Database Schema & Migrations
```bash
npm run migrate
```

### 3. Start Backend Server, AI Worker & Web App
Run each service in a separate terminal:
```bash
# Terminal 1 — Express REST API + Yjs WebSocket Server + AI Bridge (port 4000)
npm run dev:server

# Terminal 2 — BullMQ Async AI Worker
npm run dev:worker

# Terminal 3 — Vite + React 19 Frontend (port 5173)
npm run dev --workspace=@mirro/web
```

Open `http://localhost:5173` in your browser.

---

## Environment Variables

### Backend & Worker (`.env`)
| Variable | Default / Example | Required | Description |
| :--- | :--- | :--- | :--- |
| `PORT` | `4000` | Yes | HTTP & WebSocket server port |
| `DATABASE_URL` | `postgresql://mirro:mirro@localhost:5432/mirro` | Yes | PostgreSQL 16 connection string |
| `REDIS_URL` | `redis://localhost:6379` | Yes | Redis 7 connection string (Pub/Sub + BullMQ) |
| `JWT_SECRET` | `replace-with-strong-secret-in-production` | Yes | HMAC secret for signing JWTs |
| `ENABLE_EVAL_HOOKS` | `true` | No | Enables `/api/eval/session` and REST object hooks (`true` / `false`) |
| `COMPACT_THRESHOLD` | `50` | No | Number of `board_updates` before automatic `board_snapshots` compaction |
| `GEMINI_API_KEY` | *(empty)* | No | Google Gemini API key (if omitted, worker uses deterministic fallback) |
| `GEMINI_MODEL` | `gemini-2.0-flash` | No | Gemini model name for `generativelanguage.googleapis.com` |

### Frontend (`apps/web`)
| Variable | Default (Dev Proxy) | Production Example | Description |
| :--- | :--- | :--- | :--- |
| `VITE_API_URL` | `""` (Vite `/api` proxy) | `https://mirro-server.onrender.com` | Base URL for REST & SSE requests |
| `VITE_WS_URL` | `ws://localhost:5173` (Vite `/ws` proxy) | `wss://mirro-server.onrender.com` | Base WebSocket origin (client appends `/ws/:boardId`) |

---

## Test Logins & Automated Evaluation Hooks

### Browser Quick Demo Login
On the sign-in page (`http://localhost:5173`), click **"Quick Demo Login & Open Board"** to automatically provision a board + authenticated session and jump directly into the canvas.

You can also open any board directly via URL with a JWT:
```
http://localhost:5173/board/<board_id>?token=<jwt>
```

### Eval Hook `curl` Examples (requires `ENABLE_EVAL_HOOKS=true`)

1. **Provision a test board + 4 RBAC tokens (`owner`, `editor`, `commenter`, `viewer`):**
   ```bash
   curl -s -X POST http://localhost:4000/api/eval/session | jq .
   # Returns: { "board_id", "owner_token", "editor_token", "commenter_token", "viewer_token" }
   ```

2. **Create a board object as Owner/Editor:**
   ```bash
   curl -s -X POST "http://localhost:4000/api/boards/${BOARD_ID}/objects" \
     -H "Authorization: Bearer ${OWNER_TOKEN}" \
     -H "Content-Type: application/json" \
     -d '{"type":"sticky","x":120,"y":160,"w":200,"h":160,"text":"Hello Mirro"}'
   ```

3. **Read all objects from the live `Y.Doc`:**
   ```bash
   curl -s "http://localhost:4000/api/boards/${BOARD_ID}/objects" \
     -H "Authorization: Bearer ${VIEWER_TOKEN}"
   ```

4. **Update an object:**
   ```bash
   curl -s -X PATCH "http://localhost:4000/api/boards/${BOARD_ID}/objects/${OBJECT_ID}" \
     -H "Authorization: Bearer ${EDITOR_TOKEN}" \
     -H "Content-Type: application/json" \
     -d '{"x":260,"text":"Updated via REST"}'
   ```

---

## Verification Test Suites

Run the full automated verification suite across all 4 sprints:
```bash
npm run test:sprint1   # Schema, RBAC, Y.Doc persistence & cold reload
npm run test:sprint2   # 6-WS + REST convergence, WS RBAC, offline merge, Redis Pub/Sub
npm run test:sprint3   # 2,000-object cold load (<2s), auto-compaction, version restore, comments/@mentions
npm run test:sprint4   # BullMQ worker, cluster/diagram/summary/critique, cross-client AI undo
npm run build          # TypeScript + Vite production build across all 4 workspaces
```

---

## Feature Status Checklist

| Milestone / Feature | Status | Notes |
| :--- | :---: | :--- |
| **M1:** Auth, Workspaces, Boards & Server-Side RBAC | ✅ | JWT auth + `owner`/`editor`/`commenter`/`viewer` middleware (`401`/`403`) & share links |
| **M2:** Infinite 2D Canvas & 6 Object Types | ✅ | Custom DPR-scaled HTML5 `<canvas>`, viewport culling, multi-select, inline text, 8-point resize |
| **M3:** Realtime Collaboration & Offline Merge | ✅ | `y-websocket` + `y-indexeddb`, Awareness cursors, per-user `Y.UndoManager`, status pill |
| **M4:** Persistence, Compaction & Version History | ✅ | `BYTEA` snapshots + deltas, auto-compaction (`N=50`), live diff-restore, 2,000 objects < 250 ms |
| **M5:** Comments, @Mentions & Notifications | ✅ | Object-anchored threads, `@name`/`@email` autocomplete & mentions, bell polling + mark read |
| **M6:** Async AI Facilitator (Cluster, Diagram, Summary) | ✅ | BullMQ worker + SSE progress + Gemini/fallback + cross-client `/undo` & `/redo` |
| **G1:** Export (PNG / SVG / PDF) & Templates | ✅ | Offscreen PNG, vector SVG, `jsPDF` export + Sprint Retro & User Journey templates |
| **G2:** Production Docs & Deployment Configs | ✅ | `README.md`, `ARCHITECTURE.md`, `vercel.json`, `render.yaml`, Dockerfiles |
| **Bonus 1:** Redis Pub/Sub Multi-Instance Scaling | ✅ | `instanceId`-tagged sync & awareness channels with loop prevention |
| **Bonus 2:** AI System Design Critique Comments | ✅ | Automated architecture critique writing real object-anchored `comments` threads |
| **Bonus 3:** Voice-to-Sticky Notes | ✅ | Web Speech API dictation creating live, undoable sticky notes on canvas |

---

## AI Usage Log

AI tools (**Antigravity** + **Gemini**) were used iteratively across Sprints 1–5 as an engineering accelerator:
- **Sprint 1:** Scaffolded the npm workspace layout, PostgreSQL DDL (`schema.sql`), Express JWT/RBAC middleware, and `BoardDocManager` with serialized persistence queues. All RBAC boundaries (`401`/`403`) and cold-reload persistence invariants were verified via `test-sprint1.ts`.
- **Sprint 2:** Implemented `y-protocols/sync` + `y-protocols/awareness` WebSocket framing, Redis Pub/Sub cross-instance relay, and the HTML5 2D canvas engine with viewport culling. Verified 6-client + REST convergence, WS mutation blocking for viewers, offline merge, and Redis relay via `test-sprint2.ts`.
- **Sprint 3:** Designed transactional `board_snapshots` auto-compaction, diff-based live version restore, `@mention` notification flow, and PNG/SVG/PDF export + templates. Benchmarked 2,000-object cold hydration at ~200 ms (<2,000 ms target) via `test-sprint3.ts`.
- **Sprint 4:** Built the BullMQ worker (`apps/worker`), Gemini REST + deterministic heuristic fallback (`aiProvider.ts`), SSE progress stream, `undoOps`-backed cross-client AI undo/redo, canvas multi-select, and Voice-to-Sticky. Verified all 4 AI capabilities and live multi-client undo via `test-sprint4.ts`.
- **Sprint 5:** Generated `README.md`, `ARCHITECTURE.md`, deployment configs (`vercel.json`, `render.yaml`, Dockerfiles), and ran the final security hygiene & full test suite audit.
