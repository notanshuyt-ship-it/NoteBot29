import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { config } from './config.js';
import type { ChatSession, SourceDocument, UsageInfo, UserWorkspace } from './types.js';

function sanitizeSessionKey(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_-]/g, '');
  return cleaned.length >= 16 ? cleaned.slice(0, 64) : '';
}

export function createSessionKey(): string {
  return crypto.randomBytes(24).toString('hex');
}

export function getTodayDateKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export function defaultUsage(): UsageInfo {
  return {
    dateKey: getTodayDateKey(),
    questionCount: 0,
    questionLimit: config.dailyQuestionLimit,
    uploadCount: 0,
    uploadLimit: config.dailyUploadLimit,
  };
}

function getSessionFilePath(sessionKey: string): string {
  return path.join(config.dataDir, 'sessions', `${sessionKey}.json`);
}

export function getUploadDir(sessionKey: string, sourceId?: string): string {
  const base = path.join(config.dataDir, 'uploads', sessionKey);
  return sourceId ? path.join(base, sourceId) : base;
}

export function createEmptyChat(): ChatSession {
  const now = new Date().toISOString();
  return {
    id: crypto.randomUUID(),
    title: 'New chat',
    createdAt: now,
    updatedAt: now,
    selectedSourceIds: [],
    messages: [],
  };
}

export async function loadWorkspace(rawKey?: string): Promise<UserWorkspace> {
  const sessionKey = sanitizeSessionKey(rawKey || '') || createSessionKey();
  const filePath = getSessionFilePath(sessionKey);

  try {
    const raw = await fs.readFile(filePath, 'utf-8');
    const parsed = JSON.parse(raw) as UserWorkspace;
    if (!parsed.chats || parsed.chats.length === 0) {
      const chat = createEmptyChat();
      parsed.chats = [chat];
      parsed.activeChatId = chat.id;
    }
    if (!parsed.collections) {
      parsed.collections = [];
    }
    const today = getTodayDateKey();
    if (!parsed.usage || parsed.usage.dateKey !== today) {
      parsed.usage = defaultUsage();
    } else {
      parsed.usage.questionLimit = config.dailyQuestionLimit;
      parsed.usage.uploadLimit = config.dailyUploadLimit;
    }
    return { ...parsed, sessionKey };
  } catch {
    const chat = createEmptyChat();
    const workspace: UserWorkspace = {
      sessionKey,
      collections: [],
      sources: [],
      chats: [chat],
      activeChatId: chat.id,
      usage: defaultUsage(),
    };
    await saveWorkspace(workspace);
    return workspace;
  }
}

export async function saveWorkspace(workspace: UserWorkspace): Promise<void> {
  const sessionsDir = path.join(config.dataDir, 'sessions');
  await fs.mkdir(sessionsDir, { recursive: true });
  const filePath = getSessionFilePath(workspace.sessionKey);
  const tmpPath = `${filePath}.tmp`;
  await fs.writeFile(tmpPath, JSON.stringify(workspace, null, 2), 'utf-8');
  await fs.rename(tmpPath, filePath);
}

export async function saveOriginalUpload(
  sessionKey: string,
  sourceId: string,
  fileName: string,
  buffer: Buffer,
): Promise<string> {
  const dir = getUploadDir(sessionKey, sourceId);
  await fs.mkdir(dir, { recursive: true });
  const filePath = path.join(dir, fileName);
  await fs.writeFile(filePath, buffer);
  return filePath;
}

export async function deleteSourceFiles(
  sessionKey: string,
  sourceId: string,
): Promise<void> {
  const dir = getUploadDir(sessionKey, sourceId);
  await fs.rm(dir, { recursive: true, force: true });
}

export async function deleteAllSessionData(sessionKey: string): Promise<void> {
  const uploadDir = getUploadDir(sessionKey);
  const sessionFile = getSessionFilePath(sessionKey);
  await Promise.all([
    fs.rm(uploadDir, { recursive: true, force: true }),
    fs.rm(sessionFile, { force: true }),
  ]);
}

export function getOriginalFilePath(
  sessionKey: string,
  source: SourceDocument,
): string | null {
  if (!source.originalFileName) return null;
  const resolved = path.resolve(
    getUploadDir(sessionKey, source.id),
    source.originalFileName,
  );
  const expectedBase = path.resolve(getUploadDir(sessionKey, source.id));
  if (!resolved.startsWith(expectedBase)) return null;
  return resolved;
}
