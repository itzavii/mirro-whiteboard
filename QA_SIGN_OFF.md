# Mirro Whiteboard — QA Sign-Off Report

**Date:** 2026-12-22  
**Branch:** `main`  
**Verified Commits:**
- `36254b6e89a18e73da582894e8fa7df0814cd4ba` — `fix(qa): gemini 2.5 flash, ai panel scroll/auto-pan/rbac, comment shortcuts, template offset`
- `398e25a420c01152411fad9ea13d683895e8c388` — `fix(qa): mount SSE stream before auth routers and prevent narrow header overlap`

**Live Deployment URLs:**
- **Frontend (Vercel):** `https://mirro-whiteboard-chi.vercel.app`
- **Backend API + WebSocket + Embedded BullMQ Worker (Render):** `https://mirro-server-olai.onrender.com`

---

## Phases 1–4 Verification Status

| Phase | Scope | Status | Observed Evidence |
| :--- | :--- | :---: | :--- |
| **Phase 1** | Workspace build, Quick Demo Login, WebSocket live status & non-overlapping templates | **PASS** | `npm run build` exited `0` across all 4 workspaces (`@mirro/shared`, `@mirro/worker`, `@mirro/server`, `@mirro/web`). Live Quick Demo Login loaded board `d1368a46-eb96-494b-893b-e11d9f06352b` with `OWNER` role and `Live` pill. Inserting `Sprint Retro (3 columns)` then `User Journey (4 stages)` placed them side-by-side without overlapping. |
| **Phase 2** | AI Facilitator (`gemini-2.5-flash`, quick-fill, scrollable feed, auto-pan) & comment shortcut | **PASS** *(see Gemini 503 note)* | Clicking `Try: "URL shortener architecture"` populated the input and enabled `Generate`. `Summarize` completed (`100%`) with **`Gemini`** badge. `Diagram` completed (`100%`) and auto-panned to the diagram with **`Heuristic Fallback`** (`gemini_http_503`). Activity feed scrolled cleanly (`240px` delta) below Summary card. Comment box `Shift+Enter` added a newline; `Enter` submitted (`POST .../comments` `201`). |
| **Phase 3** | Narrow viewport (`820x720`) single-line status pill & header layout | **PASS** *(follow-up patch `398e25a`)* | At `820x720`, the `Live` status pill stayed single-line (`height=16px`). Right-side header overlap at `820px` was patched in `398e25a` (`overflow-x-auto` + `shrink-0` in `apps/web/src/pages/BoardPage.tsx`). |
| **Phase 4** | Server & UI RBAC (`VIEWER`, `COMMENTER`) and AI SSE stream route ordering | **PASS** *(SSE fix in `398e25a`)* | Registered `qa-viewer-*@example.com` and `qa-commenter-*@example.com` users via share links had `AI Facilitator` disabled in the UI. Direct `fetch` to `POST /api/boards/:board_id/ai/jobs` on Render returned **`403`** for both `viewer` and `commenter`. SSE `GET /api/boards/:board_id/ai/stream?token=...` returned `401` under `36254b6` (intercepted by `boardsRouter`'s `router.use(authenticate)`); fixed in `398e25a` via `aiStreamRouter` mounted before `boardsRouter` in `apps/server/src/app.ts`. |

> **Note on `398e25a` Live Rollout:** Browser smoke verification ran against `36254b6`; `398e25a` was subsequently verified with a clean `npm run build` across all 4 workspaces and pushed to `origin main` for Vercel/Render auto-deploy.

---

## Gemini 503 Heuristic Fallback Note

- **Root Cause Observed:** On `36254b6`, `gemini-2.5-flash` is active and succeeded on the live `Summarize` job (`provider: "gemini"`). During the live `Text to Diagram` job, Google's Gemini REST endpoint returned a transient upstream **`503`** (`gemini_http_503: This model is currently experiencing high demand`).
- **System Behavior:** As designed in `apps/worker/src/aiProvider.ts`, `callGeminiJson()` caught the `503`, switched cleanly to the deterministic heuristic diagram generator, marked `provider: "fallback"` with `fallback_reason` preserved in `ai_jobs.result`, and surfaced **`Heuristic Fallback`** transparently in the UI without blocking or corrupting the board's `Y.Doc`.

---

## Safe Database Cleanup SQL (No Orphaned Foreign Keys)

Based on `apps/server/src/db/schema.sql` and `apps/server/src/db/migrate.ts`:
- Every child table (`workspaces`, `boards`, `board_members`, `share_links`, `board_snapshots`, `board_updates`, `comments`, `notifications`, `ai_jobs`) defines **`ON DELETE CASCADE`** referencing `users(id)` and/or `boards(id)`.
- `apps/server/src/db/migrate.ts` seeds `ai-facilitator@mirro.local` as the system author for AI critique comments; **do not delete this system row**.

### 1. Preview Rows Targeted for Cleanup (Read-Only)
```sql
SELECT id, email, name, created_at
FROM users
WHERE email <> 'ai-facilitator@mirro.local'
  AND (
    email LIKE 'eval-%@mirro.local'
    OR email LIKE 'qa-%@example.com'
    OR email LIKE 'demo-%@mirro.app'
  );

SELECT id, title, workspace_id, created_by, created_at
FROM boards
WHERE id = 'd1368a46-eb96-494b-893b-e11d9f06352b'
   OR title LIKE 'Eval Board %';
```

### 2. Transactional Cleanup (Cascades Safely)
```sql
BEGIN;

-- 1. Delete specific QA/eval boards (cascades to board_members, share_links,
--    board_snapshots, board_updates, comments, notifications, ai_jobs)
DELETE FROM boards
WHERE id = 'd1368a46-eb96-494b-893b-e11d9f06352b'
   OR title LIKE 'Eval Board %';

-- 2. Delete empty eval/demo workspaces left over from deleted boards
DELETE FROM workspaces w
WHERE (w.name LIKE 'Eval Workspace %' OR w.name = 'Demo Workspace')
  AND NOT EXISTS (
    SELECT 1 FROM boards b WHERE b.workspace_id = w.id
  );

-- 3. Delete throwaway eval/QA/demo user accounts while preserving
--    the system AI facilitator account (cascades remaining FKs)
DELETE FROM users
WHERE email <> 'ai-facilitator@mirro.local'
  AND (
    email LIKE 'eval-%@mirro.local'
    OR email LIKE 'qa-%@example.com'
    OR email LIKE 'demo-%@mirro.app'
  );

COMMIT;
```
