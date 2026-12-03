import type {
  AuthUser,
  ChatMessage,
  ChatSession,
  CheckImproveAction,
  CheckImproveResult,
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
    let message =
      res.status >= 500
        ? `Server error (${res.status}): The server could not complete this request. Please try again or check Vercel logs.`
        : `Request failed (${res.status})`;
    try {
      const body = (await res.json()) as { error?: string; requestId?: string };
      if (body.error) {
        message = body.requestId ? `${body.error} (Ref: ${body.requestId})` : body.error;
      }
    } catch {
      // non-JSON response (e.g., Vercel 500 crash page)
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

export async function renameCollection(
  collectionId: string,
  name: string,
): Promise<{ collection: Collection }> {
  return apiFetch(`/api/collections/${encodeURIComponent(collectionId)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  });
}

export async function deleteCollection(
  collectionId: string,
  mode: 'unfile' | 'delete_docs' = 'unfile',
): Promise<{ ok: boolean; deletedDocIds: string[] }> {
  return apiFetch(
    `/api/collections/${encodeURIComponent(collectionId)}?mode=${mode}`,
    {
      method: 'DELETE',
    },
  );
}

export interface UploadProgressCallbacks {
  mode: 'supabase' | 'local';
  file: File;
  chatId: string;
  collectionId?: string | null;
  onProgress: (percent: number) => void;
  onStage: (stage: 'uploading' | 'processing' | 'indexing') => void;
  registerAbort: (abortFn: () => void) => void;
}

function xhrUpload(
  method: 'POST' | 'PUT',
  url: string,
  body: Document | XMLHttpRequestBodyInit,
  headers: Record<string, string>,
  onProgress: (percent: number) => void,
  onUploadComplete: () => void,
  registerAbort: (abortFn: () => void) => void,
): Promise<{ status: number; responseText: string; sessionHeader: string | null }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    registerAbort(() => xhr.abort());

    xhr.open(method, url, true);
    for (const [k, v] of Object.entries(headers)) {
      xhr.setRequestHeader(k, v);
    }

    xhr.upload.onprogress = (ev) => {
      if (ev.lengthComputable && ev.total > 0) {
        onProgress(Math.min(100, Math.round((ev.loaded / ev.total) * 100)));
      }
    };

    xhr.upload.onload = () => {
      onProgress(100);
      onUploadComplete();
    };

    xhr.onload = () => {
      resolve({
        status: xhr.status,
        responseText: xhr.responseText,
        sessionHeader: xhr.getResponseHeader('x-notbot-session'),
      });
    };

    xhr.onerror = () => reject(new Error('Network error while uploading. Check your connection and retry.'));
    xhr.onabort = () => reject(new Error('CANCELLED'));
    xhr.send(body);
  });
}

const DIRECT_CLOUD_THRESHOLD_BYTES = 4 * 1024 * 1024; // 4 MB

export async function uploadFileWithProgress(
  params: UploadProgressCallbacks,
): Promise<{ source: SourceSummary; chat?: ChatSession }> {
  const { mode, file, chatId, collectionId, onProgress, onStage, registerAbort } = params;

  if (mode === 'supabase' && file.size > DIRECT_CLOUD_THRESHOLD_BYTES) {
    onStage('uploading');
    const target = await apiFetch<{
      documentId: string;
      storagePath: string;
      signedUrl: string;
      safeName: string;
    }>('/api/sources/upload-url', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type,
        sizeBytes: file.size,
        collectionId: collectionId || null,
      }),
    });

    let aborted = false;
    registerAbort(() => {
      aborted = true;
    });

    const putRes = await xhrUpload(
      'PUT',
      target.signedUrl,
      file,
      { 'Content-Type': file.type || 'application/octet-stream' },
      onProgress,
      () => onStage('processing'),
      registerAbort,
    );

    if (aborted) throw new Error('CANCELLED');
    if (putRes.status < 200 || putRes.status >= 300) {
      let msg = `Cloud storage upload failed (${putRes.status}).`;
      try {
        const parsed = JSON.parse(putRes.responseText) as { message?: string; error?: string };
        if (parsed.message || parsed.error) msg = parsed.message || parsed.error || msg;
      } catch {
        // keep status message
      }
      throw new Error(msg);
    }

    onStage('indexing');
    return apiFetch<{ source: SourceSummary; chat?: ChatSession }>('/api/sources/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        documentId: target.documentId,
        storagePath: target.storagePath,
        fileName: target.safeName,
        sizeBytes: file.size,
        chatId,
        collectionId: collectionId || null,
      }),
    });
  }

  // Local mode XHR upload with real byte progress
  onStage('uploading');
  const form = new FormData();
  form.append('file', file);
  form.append('chatId', chatId);
  if (collectionId) form.append('collectionId', collectionId);

  const res = await xhrUpload(
    'POST',
    '/api/sources/upload',
    form,
    getAuthHeaders(),
    onProgress,
    () => onStage('processing'),
    registerAbort,
  );

  if (res.sessionHeader) saveSessionKey(res.sessionHeader);
  let parsed: { source?: SourceSummary; chat?: ChatSession; error?: string } = {};
  try {
    parsed = JSON.parse(res.responseText);
  } catch {
    // ignore
  }
  if (res.status < 200 || res.status >= 300 || !parsed.source) {
    throw new Error(parsed.error || `Upload failed (${res.status}).`);
  }
  return { source: parsed.source, chat: parsed.chat };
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

export async function runCheckAndImprove(params: {
  action: CheckImproveAction;
  passage: string;
  sourceId?: string;
  pageNumber?: number;
  sourceName?: string;
  pageLabel?: string;
}): Promise<{ result: CheckImproveResult; usage?: UsageInfo }> {
  return apiFetch('/api/check-improve', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(params),
  });
}
