import type {
  AuthUser,
  ChatMessage,
  ChatSession,
  Collection,
  HealthInfo,
  PageDetailResponse,
  SourceSummary,
  StudyNote,
  UsageInfo,
  WorkspaceResponse,
} from './types';

const SESSION_STORAGE_KEY = 'notbot_session_key';
const AUTH_TOKEN_KEY = 'notbot_auth_token';

export function getSessionKey(): string {
  return localStorage.getItem(SESSION_STORAGE_KEY) || '';
}

function saveSessionKey(key: string | null) {
  if (key) {
    localStorage.setItem(SESSION_STORAGE_KEY, key);
  }
}

export function getAuthToken(): string {
  return localStorage.getItem(AUTH_TOKEN_KEY) || '';
}

export function saveAuthToken(token: string | null) {
  if (token) {
    localStorage.setItem(AUTH_TOKEN_KEY, token);
  } else {
    localStorage.removeItem(AUTH_TOKEN_KEY);
  }
}

export function getAuthHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  const token = getAuthToken();
  if (token) {
    headers['Authorization'] = `Bearer ${token}`;
  }
  const sessionKey = getSessionKey();
  if (sessionKey) {
    headers['x-notbot-session'] = sessionKey;
  }
  return headers;
}

async function apiFetch<T>(url: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  const authHeaders = getAuthHeaders();
  for (const [k, v] of Object.entries(authHeaders)) {
    headers.set(k, v);
  }

  const res = await fetch(url, { ...init, headers });
  const returnedSession = res.headers.get('x-notbot-session');
  if (returnedSession) {
    saveSessionKey(returnedSession);
  }

  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // ignore parse errors
    }
    throw new Error(message);
  }

  return (await res.json()) as T;
}

export async function fetchHealth(): Promise<HealthInfo> {
  return apiFetch<HealthInfo>('/api/health');
}

export async function fetchWorkspace(): Promise<WorkspaceResponse> {
  const data = await apiFetch<WorkspaceResponse>('/api/workspace');
  if (data.mode === 'local') {
    saveSessionKey(data.sessionKey);
  }
  return data;
}

export async function signUp(
  email: string,
  password: string,
): Promise<{ user: AuthUser | null; accessToken: string | null; needsEmailConfirmation: boolean }> {
  const res = await apiFetch<{
    user: AuthUser | null;
    accessToken: string | null;
    needsEmailConfirmation: boolean;
  }>('/api/auth/signup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  if (res.accessToken) saveAuthToken(res.accessToken);
  return res;
}

export async function signIn(
  email: string,
  password: string,
): Promise<{ user: AuthUser; accessToken: string }> {
  const res = await apiFetch<{ user: AuthUser; accessToken: string }>('/api/auth/signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  });
  saveAuthToken(res.accessToken);
  return res;
}

export function signOut() {
  saveAuthToken(null);
}

export async function loadDemoLibrary(
  chatId: string,
): Promise<{ sources: SourceSummary[]; chats: ChatSession[]; activeChatId: string }> {
  return apiFetch('/api/demo/load', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chatId }),
  });
}

export async function createCollection(name: string): Promise<{ collection: Collection }> {
  return apiFetch('/api/collections', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export async function deleteCollection(collectionId: string): Promise<void> {
  await apiFetch(`/api/collections/${encodeURIComponent(collectionId)}`, {
    method: 'DELETE',
  });
}

export async function uploadFileSource(
  file: File,
  chatId: string,
  collectionId?: string | null,
): Promise<{ source: SourceSummary; chat?: ChatSession }> {
  const form = new FormData();
  form.append('file', file);
  form.append('chatId', chatId);
  if (collectionId) form.append('collectionId', collectionId);
  return apiFetch<{ source: SourceSummary; chat?: ChatSession }>('/api/sources/upload', {
    method: 'POST',
    body: form,
  });
}

export async function addNoteSource(
  title: string,
  content: string,
  chatId: string,
  collectionId?: string | null,
): Promise<{ source: SourceSummary; chat?: ChatSession }> {
  return apiFetch<{ source: SourceSummary; chat?: ChatSession }>('/api/sources/note', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title, content, chatId, collectionId }),
  });
}

export async function updateSource(
  sourceId: string,
  updates: { name?: string; collectionId?: string | null },
): Promise<void> {
  await apiFetch(`/api/sources/${encodeURIComponent(sourceId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(updates),
  });
}

export async function deleteSource(sourceId: string): Promise<void> {
  await apiFetch<{ ok: boolean }>(`/api/sources/${encodeURIComponent(sourceId)}`, {
    method: 'DELETE',
  });
}

export async function createChat(
  selectedSourceIds: string[],
): Promise<{ chat: ChatSession; activeChatId: string }> {
  return apiFetch<{ chat: ChatSession; activeChatId: string }>('/api/chats', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ selectedSourceIds }),
  });
}

export async function selectChat(chatId: string): Promise<void> {
  await apiFetch(`/api/chats/${encodeURIComponent(chatId)}/select`, {
    method: 'POST',
  });
}

export async function updateChatSources(
  chatId: string,
  selectedSourceIds: string[],
): Promise<{ chat: ChatSession }> {
  return apiFetch<{ chat: ChatSession }>(
    `/api/chats/${encodeURIComponent(chatId)}/sources`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ selectedSourceIds }),
    },
  );
}

export async function askQuestion(
  chatId: string,
  question: string,
  demoMode = false,
): Promise<{ chat: ChatSession; assistantMessage: ChatMessage; usage?: UsageInfo }> {
  return apiFetch<{ chat: ChatSession; assistantMessage: ChatMessage; usage?: UsageInfo }>(
    `/api/chats/${encodeURIComponent(chatId)}/ask`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ question, demoMode }),
    },
  );
}

export async function generateStudyNote(
  chatId: string,
  messageId: string,
): Promise<{ studyNote: StudyNote }> {
  return apiFetch<{ studyNote: StudyNote }>(
    `/api/chats/${encodeURIComponent(chatId)}/messages/${encodeURIComponent(messageId)}/study-note`,
    { method: 'POST' },
  );
}

export async function fetchPageDetail(
  sourceId: string,
  pageNumber: number,
): Promise<PageDetailResponse> {
  return apiFetch<PageDetailResponse>(
    `/api/sources/${encodeURIComponent(sourceId)}/page/${pageNumber}`,
  );
}

export function getSourceFileUrl(sourceId: string): string {
  return `/api/sources/${encodeURIComponent(sourceId)}/file`;
}

export async function deleteAllData(): Promise<WorkspaceResponse> {
  const data = await apiFetch<WorkspaceResponse>('/api/data', {
    method: 'DELETE',
  });
  if (data.mode === 'local') {
    saveSessionKey(data.sessionKey);
  }
  return data;
}
