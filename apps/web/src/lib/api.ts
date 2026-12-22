import type {
  BoardRole,
  EvalSessionResponse,
  ShareableRole,
} from '@mirro/shared';

const API_BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? '';

export function getWsBaseUrl(): string {
  const configured = import.meta.env.VITE_WS_URL as string | undefined;
  if (configured) {
    return `${configured.replace(/\/$/, '')}/ws`;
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
};
