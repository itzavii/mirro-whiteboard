import type {
  AiJobRecord,
  AiUndoResponse,
  BoardComment,
  BoardMemberSummary,
  BoardRole,
  BoardVersionSummary,
  CreateAiJobInput,
  EvalSessionResponse,
  ShareableRole,
  UserNotification,
} from '@mirro/shared';

function normalizeApiBase(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

const API_BASE = normalizeApiBase(import.meta.env.VITE_API_URL as string | undefined);

export function getWsBaseUrl(): string {
  const configured = (import.meta.env.VITE_WS_URL as string | undefined)?.trim();
  if (configured) {
    let normalized = configured.replace(/\/+$/, '').replace(/\/ws$/i, '');
    if (/^https?:\/\//i.test(normalized)) {
      normalized = normalized.replace(/^http/i, 'ws');
    } else if (!/^wss?:\/\//i.test(normalized)) {
      normalized = `wss://${normalized}`;
    }
    return `${normalized}/ws`;
  }
  if (API_BASE) {
    return `${API_BASE.replace(/^http/i, 'ws')}/ws`;
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
}

export interface User {
  id: string;
  email: string;
  name: string;
}

export interface Workspace {
  id: string;
  name: string;
  owner_id: string;
  created_at: string;
}

export interface BoardSummary {
  id: string;
  workspace_id: string;
  title: string;
  created_by: string;
  created_at: string;
  updated_at: string;
  role: BoardRole;
}

export interface ShareLink {
  id: string;
  board_id: string;
  token: string;
  role: BoardRole;
  expires_at: string | null;
  created_at: string;
}

const TOKEN_STORAGE_KEY = 'mirro_jwt_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) {
    localStorage.setItem(TOKEN_STORAGE_KEY, token);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

async function apiFetch<T>(
  path: string,
  options: RequestInit = {},
  tokenOverride?: string | null,
): Promise<T> {
  const token = tokenOverride ?? getStoredToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string> | undefined) ?? {}),
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const data = (await res.json().catch(() => ({}))) as { error?: string };
  if (!res.ok) {
    if (res.status === 405 && !API_BASE && import.meta.env.PROD) {
      throw new ApiError(
        405,
        'Request failed (405): VITE_API_URL is empty in this production build. Set VITE_API_URL in Vercel and redeploy.',
      );
    }
    throw new ApiError(res.status, data.error ?? `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  register(email: string, name: string, password: string) {
    return apiFetch<{ user: User; token: string }>('/api/auth/register', {
      method: 'POST',
      body: JSON.stringify({ email, name, password }),
    });
  },
  login(email: string, password: string) {
    return apiFetch<{ user: User; token: string }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    });
  },
  me(tokenOverride?: string) {
    return apiFetch<{ user: User }>('/api/auth/me', {}, tokenOverride);
  },
  createEvalSession() {
    return apiFetch<EvalSessionResponse>('/api/eval/session', {
      method: 'POST',
    });
  },
  listWorkspaces() {
    return apiFetch<{ workspaces: Workspace[] }>('/api/workspaces');
  },
  createWorkspace(name: string) {
    return apiFetch<{ workspace: Workspace }>('/api/workspaces', {
      method: 'POST',
      body: JSON.stringify({ name }),
    });
  },
  listBoards() {
    return apiFetch<{ boards: BoardSummary[] }>('/api/boards');
  },
  createBoard(workspaceId: string, title: string) {
    return apiFetch<{ board: BoardSummary; role: BoardRole }>('/api/boards', {
      method: 'POST',
      body: JSON.stringify({ workspaceId, title }),
    });
  },
  getBoard(boardId: string, tokenOverride?: string) {
    return apiFetch<{ board: BoardSummary; role: BoardRole }>(
      `/api/boards/${boardId}`,
      {},
      tokenOverride,
    );
  },
  deleteBoard(boardId: string) {
    return apiFetch<void>(`/api/boards/${boardId}`, { method: 'DELETE' });
  },
  createShareLink(boardId: string, role: ShareableRole, expiresInHours = 168) {
    return apiFetch<{ share_link: ShareLink }>(`/api/boards/${boardId}/share`, {
      method: 'POST',
      body: JSON.stringify({ role, expiresInHours }),
    });
  },
  joinShareLink(token: string) {
    return apiFetch<{ board_id: string; role: BoardRole }>(
      `/api/share/${encodeURIComponent(token)}/join`,
      { method: 'POST' },
    );
  },
  listBoardMembers(boardId: string, tokenOverride?: string) {
    return apiFetch<{ members: BoardMemberSummary[] }>(
      `/api/boards/${boardId}/members`,
      {},
      tokenOverride,
    );
  },
  listVersions(boardId: string, tokenOverride?: string) {
    return apiFetch<{ versions: BoardVersionSummary[] }>(
      `/api/boards/${boardId}/versions`,
      {},
      tokenOverride,
    );
  },
  createVersion(boardId: string, label?: string, tokenOverride?: string) {
    return apiFetch<{ version: BoardVersionSummary }>(
      `/api/boards/${boardId}/versions`,
      {
        method: 'POST',
        body: JSON.stringify(label ? { label } : {}),
      },
      tokenOverride,
    );
  },
  restoreVersion(boardId: string, versionId: number, tokenOverride?: string) {
    return apiFetch<{
      restored_version: number;
      label: string | null;
      objects_count: number;
    }>(
      `/api/boards/${boardId}/versions/${versionId}/restore`,
      { method: 'POST' },
      tokenOverride,
    );
  },
  listComments(boardId: string, tokenOverride?: string) {
    return apiFetch<{ comments: BoardComment[] }>(
      `/api/boards/${boardId}/comments`,
      {},
      tokenOverride,
    );
  },
  createComment(
    boardId: string,
    body: string,
    objectId?: string | null,
    tokenOverride?: string,
  ) {
    return apiFetch<{ comment: BoardComment }>(
      `/api/boards/${boardId}/comments`,
      {
        method: 'POST',
        body: JSON.stringify({
          body,
          ...(objectId ? { object_id: objectId } : {}),
        }),
      },
      tokenOverride,
    );
  },
  updateComment(
    boardId: string,
    commentId: string,
    resolved?: boolean,
    tokenOverride?: string,
  ) {
    return apiFetch<{ comment: BoardComment }>(
      `/api/boards/${boardId}/comments/${commentId}`,
      {
        method: 'PATCH',
        body: JSON.stringify(resolved === undefined ? {} : { resolved }),
      },
      tokenOverride,
    );
  },
  listNotifications(tokenOverride?: string) {
    return apiFetch<{
      notifications: UserNotification[];
      unread_count: number;
    }>('/api/notifications', {}, tokenOverride);
  },
  markNotificationRead(id: string, tokenOverride?: string) {
    return apiFetch<{ notification: UserNotification }>(
      `/api/notifications/${id}/read`,
      { method: 'PATCH' },
      tokenOverride,
    );
  },
  createAiJob(
    boardId: string,
    payload: CreateAiJobInput,
    tokenOverride?: string,
  ) {
    return apiFetch<{ job_id: string; status: 'queued' }>(
      `/api/boards/${boardId}/ai/jobs`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
      tokenOverride,
    );
  },
  listAiJobs(boardId: string, tokenOverride?: string) {
    return apiFetch<{ jobs: AiJobRecord[] }>(
      `/api/boards/${boardId}/ai/jobs`,
      {},
      tokenOverride,
    );
  },
  getAiJob(boardId: string, jobId: string, tokenOverride?: string) {
    return apiFetch<{ job: AiJobRecord }>(
      `/api/boards/${boardId}/ai/jobs/${jobId}`,
      {},
      tokenOverride,
    );
  },
  undoAiJob(boardId: string, jobId: string, tokenOverride?: string) {
    return apiFetch<AiUndoResponse>(
      `/api/boards/${boardId}/ai/jobs/${jobId}/undo`,
      { method: 'POST' },
      tokenOverride,
    );
  },
  redoAiJob(boardId: string, jobId: string, tokenOverride?: string) {
    return apiFetch<{ job_id: string; undone: boolean }>(
      `/api/boards/${boardId}/ai/jobs/${jobId}/redo`,
      { method: 'POST' },
      tokenOverride,
    );
  },
  getAiStreamUrl(boardId: string, token: string) {
    return `${API_BASE}/api/boards/${boardId}/ai/stream?token=${encodeURIComponent(token)}`;
  },
};
