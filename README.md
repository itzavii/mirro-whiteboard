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
| `EMBED_WORKER` | `false` | No | Runs the BullMQ AI worker inside `apps/server` (`true` for single-service free-tier deploys) |
| `COMPACT_THRESHOLD` | `50` | No | Number of `board_updates` before automatic `board_snapshots` compaction |
| `GEMINI_API_KEY` | *(empty)* | No | Google Gemini API key (if omitted, worker uses deterministic fallback) |
| `GEMINI_MODEL` | `gemini-2.5-flash` | No | Gemini model name for `generativelanguage.googleapis.com` |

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

## Feature Verification Matrix

| Milestone / Feature | Documented | Implemented | Tested Locally | Verified Live |
| :--- | :---: | :---: | :--- | :--- |
| **M1:** Auth, Workspaces, Boards, Share Links & Server RBAC (`401`/`403`) | Yes | Yes | Automated (`test-sprint1.ts`) | Signed off ([QA_SIGN_OFF.md](QA_SIGN_OFF.md)): Quick Demo Login, share links & Render `403` (`36254b6`, `398e25a`, `b59da3f`) |
| **M2:** Infinite 2D Canvas, 6 Object Types, Multi-Select, Viewport Culling | Yes | Yes | Typechecked & bundled (`npm run build`) | Signed off: live Vercel canvas + `820x720` header/pill responsiveness (`36254b6`, `398e25a`) |
| **M3:** Realtime Yjs WS Sync, Awareness Cursors, `y-indexeddb` Offline Merge | Yes | Yes | Automated 6-WS + REST + offline merge (`test-sprint2.ts`) | Signed off: live WS connection (`Live` pill) on Vercel/Render (`36254b6`); multi-client offline merge verified locally |
| **M4:** `BYTEA` Compaction, Live Diff Version Restore, 2,000-Object Cold Load | Yes | Yes | Automated (`test-sprint3.ts`, <2s cold load) | Live DB persistence active on Render; 2k benchmark & version restore verified locally |
| **M5:** Comments, `@mention` Autocomplete, Notifications & Viewer `403` | Yes | Yes | Automated (`test-sprint3.ts`); UI built (`npm run build`) | Signed off: `Enter` / `Shift+Enter` submit (`POST .../comments` `201`) live (`36254b6`); mentions/notifications verified locally |
| **M6:** Async BullMQ AI (`cluster`, `diagram`, `summary`), Provider Transparency & Conflict-Safe Undo | Yes | Yes | Automated (`test-sprint4.ts`, `provider=fallback` locally) | Signed off (`36254b6`, `398e25a`): `Summarize` via `Gemini`, `Diagram` auto-pan + `Heuristic Fallback` on upstream `503`, RBAC `403`, SSE route fix |
| **G1:** PNG / SVG / PDF Export & Retro / User Journey Templates | Yes | Yes | Built (`tsc --noEmit && vite build`) | Signed off: non-overlapping Retro & User Journey templates live (`36254b6`); export download pending manual check |
| **G2:** `README.md`, `ARCHITECTURE.md`, `vercel.json`, `render.yaml`, Dockerfiles | Yes | Yes | Security & git hygiene audit passed | Signed off: live on Vercel + Render (`36254b6`, `398e25a`, `b59da3f`) |
| **Bonus 1:** Redis Pub/Sub Multi-Instance Scaling (`instanceId` loop guard) | Yes | Yes | Automated cross-instance Redis relay (`test-sprint2.ts`) | Verified locally; production runs single Render web instance (`EMBED_WORKER=true`) |
| **Bonus 2:** AI System Critique Comments (`comments` table + live refresh) | Yes | Yes | Automated (`test-sprint4.ts`) | Verified locally; `ai-facilitator@mirro.local` author seeded in live DB |
| **Bonus 3:** Voice-to-Sticky Notes (Web Speech API) | Yes | Yes | Typechecked & bundled (`npm run build`) | Deployed on Vercel; requires mic-enabled browser |

See [QA_SIGN_OFF.md](QA_SIGN_OFF.md) for live deployment URLs, Phase 1–4 smoke evidence (commits `36254b6`, `398e25a`, `b59da3f`), and safe DB cleanup SQL.

---

## 2,000-Object Cold Load Benchmark Methodology

Measured in `apps/server/src/scripts/test-sprint3.ts`:
- **Environment:** Local Windows host running Node.js v24.16.0 with Docker Desktop containers for `postgres:16-alpine` (localhost:5432) and `redis:7-alpine` (localhost:6379).
- **Seed & Compaction:** Inserts 2,000 objects evenly across all 6 types (`sticky`, `rect`, `ellipse`, `text`, `connector`, `frame`) into a `Y.Doc` and compacts into a single `board_snapshots` `BYTEA` row (`saveSnapshot(boardId, '2k benchmark', true)`).
- **Cold State Guarantee:** Calls `await docManager.evictDoc(boardId)` and asserts `docManager.isLoaded(boardId) === false` before starting the timer.
- **Measured Metric:** Wall-clock `performance.now()` around `GET /api/boards/:board_id/objects` (PostgreSQL `SELECT`, Yjs `Y.applyUpdate` hydration, `Y.Map.toJSON()` serialization, and HTTP JSON response). Always assert `objects.length === 2000` and `loadTimeMs < 2000` (local runs measure ~174–340 ms).

---

## AI Usage Log

AI tools (**Antigravity** + **Gemini**) were used iteratively across Sprints 1–5 as an engineering accelerator:
- **Sprint 1:** Scaffolded the npm workspace layout, PostgreSQL DDL (`schema.sql`), Express JWT/RBAC middleware, and `BoardDocManager` with serialized persistence queues. All RBAC boundaries (`401`/`403`) and cold-reload persistence invariants were verified via `test-sprint1.ts`.
- **Sprint 2:** Implemented `y-protocols/sync` + `y-protocols/awareness` WebSocket framing, Redis Pub/Sub cross-instance relay, and the HTML5 2D canvas engine with viewport culling. Verified 6-client + REST convergence, WS mutation blocking for viewers, offline merge, and Redis relay via `test-sprint2.ts`.
- **Sprint 3:** Designed transactional `board_snapshots` auto-compaction, diff-based live version restore, `@mention` notification flow, and PNG/SVG/PDF export + templates. Benchmarked 2,000-object cold hydration at ~200 ms (<2,000 ms target) via `test-sprint3.ts`.
- **Sprint 4:** Built the BullMQ worker (`apps/worker`), Gemini REST + deterministic heuristic fallback (`aiProvider.ts`), SSE progress stream, `undoOps`-backed cross-client AI undo/redo, canvas multi-select, and Voice-to-Sticky. Verified all 4 AI capabilities and live multi-client undo via `test-sprint4.ts`.
- **Sprint 5:** Generated `README.md`, `ARCHITECTURE.md`, deployment configs (`vercel.json`, `render.yaml`, Dockerfiles), and ran the final security hygiene & full test suite audit.
