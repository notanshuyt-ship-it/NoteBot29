import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { config, isSupabaseConfigured } from './config.js';
import {
  createEmptyChat,
  defaultUsage,
  deleteAllSessionData,
  deleteSourceFiles,
  getOriginalFilePath,
  getTodayDateKey,
  loadWorkspace,
  saveOriginalUpload,
  saveWorkspace,
} from './storage.js';
import { getSupabaseAdminClient, getSupabaseUserClient } from './supabaseClient.js';
import type {
  AuthUser,
  ChatMessage,
  ChatSession,
  Collection,
  SourceDocument,
  SourcePage,
  StudyNote,
  UsageInfo,
  UserWorkspace,
} from './types.js';

export interface RequestAuth {
  mode: 'supabase' | 'local';
  sessionKey: string;
  accessToken?: string;
  user?: AuthUser;
}

const STORAGE_BUCKET = 'notbot-files';

export async function resolveRequestAuth(headers: {
  authorization?: string;
  sessionKey?: string;
}): Promise<RequestAuth> {
  if (isSupabaseConfigured() && headers.authorization?.startsWith('Bearer ')) {
    const token = headers.authorization.slice(7).trim();
    if (token) {
      const sb = getSupabaseUserClient(token);
      const { data, error } = await sb.auth.getUser(token);
      if (!error && data.user) {
        return {
          mode: 'supabase',
          sessionKey: data.user.id,
          accessToken: token,
          user: {
            id: data.user.id,
            email: data.user.email || 'user',
          },
        };
      }
    }
  }

  const ws = await loadWorkspace(headers.sessionKey);
  return {
    mode: 'local',
    sessionKey: ws.sessionKey,
  };
}

export async function getWorkspace(auth: RequestAuth): Promise<UserWorkspace> {
  if (auth.mode === 'local') {
    return loadWorkspace(auth.sessionKey);
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const userId = auth.user!.id;
  const today = getTodayDateKey();

  const [colRes, docRes, chatRes, msgRes, usageRes] = await Promise.all([
    sb.from('collections').select('*').order('created_at', { ascending: true }),
    sb.from('documents').select('*').order('created_at', { ascending: false }),
    sb.from('chats').select('*').order('updated_at', { ascending: false }),
    sb.from('chat_messages').select('*').order('created_at', { ascending: true }),
    sb
      .from('usage_counters')
      .select('*')
      .eq('user_id', userId)
      .eq('date_key', today)
      .maybeSingle(),
  ]);

  const firstErr =
    colRes.error || docRes.error || chatRes.error || msgRes.error || usageRes.error;
  if (firstErr) {
    throw new Error(
      `Database error (${firstErr.message}). Make sure the Supabase SQL migration (001_notbot_schema.sql) has been applied.`,
    );
  }

  const docIds = (docRes.data || []).map((d) => d.id as string);
  let pagesByDoc = new Map<string, SourcePage[]>();
  if (docIds.length > 0) {
    const pageRes = await sb
      .from('document_pages')
      .select('document_id, page_number, page_label, text, spans, has_exact_positions, is_scanned_or_empty, legibility_note')
      .in('document_id', docIds)
      .order('page_number', { ascending: true });

    for (const row of pageRes.data || []) {
      const list = pagesByDoc.get(row.document_id as string) || [];
      list.push({
        pageNumber: row.page_number as number,
        pageLabel: row.page_label as string,
        text: (row.text as string) || '',
        spans: (row.spans as SourcePage['spans']) || undefined,
        hasExactPositions: Boolean(row.has_exact_positions),
        isScannedOrEmpty: Boolean(row.is_scanned_or_empty),
        legibilityNote: (row.legibility_note as string | null) || undefined,
      });
      pagesByDoc.set(row.document_id as string, list);
    }
  }

  const collections: Collection[] = (colRes.data || []).map((c) => ({
    id: c.id as string,
    name: c.name as string,
    createdAt: c.created_at as string,
  }));

  const sources: SourceDocument[] = (docRes.data || []).map((d) => ({
    id: d.id as string,
    name: d.name as string,
    kind: d.kind as SourceDocument['kind'],
    mimeType: d.mime_type as string,
    sizeBytes: Number(d.size_bytes || 0),
    status: d.status as SourceDocument['status'],
    statusMessage: (d.status_message as string) || '',
    warning: (d.warning as string | null) || undefined,
    createdAt: d.created_at as string,
    collectionId: (d.collection_id as string | null) || null,
    storagePath: (d.storage_path as string | null) || undefined,
    pageCount: Number(d.page_count || 0),
    pages: pagesByDoc.get(d.id as string) || [],
  }));

  const msgsByChat = new Map<string, ChatMessage[]>();
  for (const m of msgRes.data || []) {
    const list = msgsByChat.get(m.chat_id as string) || [];
    list.push({
      id: m.id as string,
      role: m.role as ChatMessage['role'],
      content: m.content as string,
      createdAt: m.created_at as string,
      insufficientEvidence: Boolean(m.insufficient_evidence),
      uncertaintyNote: (m.uncertainty_note as string | null) || undefined,
      citations: (m.citations as ChatMessage['citations']) || undefined,
      studyNote: (m.study_note as StudyNote | null) || undefined,
      sourceIdsUsed: (m.source_ids_used as string[] | null) || undefined,
    });
    msgsByChat.set(m.chat_id as string, list);
  }

  let chats: ChatSession[] = (chatRes.data || []).map((c) => ({
    id: c.id as string,
    title: c.title as string,
    createdAt: c.created_at as string,
    updatedAt: c.updated_at as string,
    selectedSourceIds: (c.selected_document_ids as string[]) || [],
    messages: msgsByChat.get(c.id as string) || [],
  }));

  if (chats.length === 0) {
    const created = await createNewChat(auth, []);
    chats = [created];
  }

  const usage: UsageInfo = usageRes.data
    ? {
        dateKey: today,
        questionCount: Number(usageRes.data.question_count || 0),
        questionLimit: config.dailyQuestionLimit,
        uploadCount: Number(usageRes.data.upload_count || 0),
        uploadLimit: config.dailyUploadLimit,
      }
    : defaultUsage();

  return {
    sessionKey: auth.sessionKey,
    user: auth.user,
    collections,
    sources,
    chats,
    activeChatId: chats[0].id,
    usage,
  };
}

export async function createCollection(
  auth: RequestAuth,
  name: string,
): Promise<Collection> {
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) throw new Error('Folder name cannot be empty.');

  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    if (ws.collections.some((c) => c.name.toLowerCase() === cleanName.toLowerCase())) {
      throw new Error(`A folder named "${cleanName}" already exists.`);
    }
    const col: Collection = {
      id: crypto.randomUUID(),
      name: cleanName,
      createdAt: new Date().toISOString(),
    };
    ws.collections.push(col);
    await saveWorkspace(ws);
    return col;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const { data: existing } = await sb
    .from('collections')
    .select('id, name')
    .eq('user_id', auth.user!.id);
  if (
    (existing || []).some(
      (c) => String(c.name).trim().toLowerCase() === cleanName.toLowerCase(),
    )
  ) {
    throw new Error(`A folder named "${cleanName}" already exists.`);
  }

  const { data, error } = await sb
    .from('collections')
    .insert({ user_id: auth.user!.id, name: cleanName })
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'Could not create folder.');
  return {
    id: data.id as string,
    name: data.name as string,
    createdAt: data.created_at as string,
  };
}

export async function renameCollection(
  auth: RequestAuth,
  collectionId: string,
  name: string,
): Promise<Collection> {
  const cleanName = name.trim().slice(0, 80);
  if (!cleanName) throw new Error('Folder name cannot be empty.');

  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const col = ws.collections.find((c) => c.id === collectionId);
    if (!col) throw new Error('Folder not found.');
    if (
      ws.collections.some(
        (c) => c.id !== collectionId && c.name.toLowerCase() === cleanName.toLowerCase(),
      )
    ) {
      throw new Error(`A folder named "${cleanName}" already exists.`);
    }
    col.name = cleanName;
    await saveWorkspace(ws);
    return col;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const { data: existing } = await sb
    .from('collections')
    .select('id, name')
    .eq('user_id', auth.user!.id);
  if (
    (existing || []).some(
      (c) =>
        c.id !== collectionId &&
        String(c.name).trim().toLowerCase() === cleanName.toLowerCase(),
    )
  ) {
    throw new Error(`A folder named "${cleanName}" already exists.`);
  }

  const { data, error } = await sb
    .from('collections')
    .update({ name: cleanName })
    .eq('id', collectionId)
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'Could not rename folder.');
  return {
    id: data.id as string,
    name: data.name as string,
    createdAt: data.created_at as string,
  };
}

export async function deleteCollection(
  auth: RequestAuth,
  collectionId: string,
  mode: 'unfile' | 'delete_docs' = 'unfile',
): Promise<string[]> {
  const deletedDocIds: string[] = [];

  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    ws.collections = ws.collections.filter((c) => c.id !== collectionId);
    if (mode === 'delete_docs') {
      const toDelete = ws.sources.filter((s) => s.collectionId === collectionId);
      for (const s of toDelete) {
        deletedDocIds.push(s.id);
        await deleteSourceFiles(auth.sessionKey, s.id);
      }
      ws.sources = ws.sources.filter((s) => s.collectionId !== collectionId);
      const deletedSet = new Set(deletedDocIds);
      for (const chat of ws.chats) {
        chat.selectedSourceIds = chat.selectedSourceIds.filter((id) => !deletedSet.has(id));
      }
    } else {
      for (const s of ws.sources) {
        if (s.collectionId === collectionId) s.collectionId = null;
      }
    }
    await saveWorkspace(ws);
    return deletedDocIds;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  if (mode === 'delete_docs') {
    const { data: docsInCol } = await sb
      .from('documents')
      .select('id')
      .eq('collection_id', collectionId);
    for (const d of docsInCol || []) {
      const docId = d.id as string;
      await deleteDocument(auth, docId);
      deletedDocIds.push(docId);
    }
  }
  await sb.from('collections').delete().eq('id', collectionId);
  return deletedDocIds;
}

export async function createSignedUploadTarget(
  auth: RequestAuth,
  safeName: string,
): Promise<{
  documentId: string;
  storagePath: string;
  signedUrl: string;
  token: string;
}> {
  if (auth.mode !== 'supabase' || !auth.user) {
    throw new Error('Sign in required for cloud upload.');
  }
  const admin = getSupabaseAdminClient();
  const documentId = crypto.randomUUID();
  const storagePath = `${auth.user.id}/${documentId}/${safeName}`;
  const { data, error } = await admin.storage
    .from(STORAGE_BUCKET)
    .createSignedUploadUrl(storagePath);

  if (error || !data) {
    throw new Error(
      error?.message ||
        'Could not create cloud upload URL. Check that the private "notbot-files" bucket exists in Supabase.',
    );
  }

  return {
    documentId,
    storagePath,
    signedUrl: data.signedUrl,
    token: data.token,
  };
}

export async function downloadFromPrivateStorage(storagePath: string): Promise<Buffer> {
  const admin = getSupabaseAdminClient();
  const { data, error } = await admin.storage.from(STORAGE_BUCKET).download(storagePath);
  if (error || !data) {
    throw new Error(error?.message || 'Could not read uploaded file from private storage.');
  }
  return Buffer.from(await data.arrayBuffer());
}

export async function removeFromPrivateStorage(storagePath: string): Promise<void> {
  const admin = getSupabaseAdminClient();
  await admin.storage.from(STORAGE_BUCKET).remove([storagePath]);
}

export async function saveNewDocument(
  auth: RequestAuth,
  doc: SourceDocument,
  fileBuffer: Buffer | null,
  chatId: string,
): Promise<{ source: SourceDocument; chat?: ChatSession }> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    if (fileBuffer && doc.originalFileName) {
      await saveOriginalUpload(auth.sessionKey, doc.id, doc.originalFileName, fileBuffer);
    }
    ws.sources.unshift(doc);
    const chat = ws.chats.find((c) => c.id === chatId);
    if (chat && !chat.selectedSourceIds.includes(doc.id)) {
      chat.selectedSourceIds.push(doc.id);
      chat.updatedAt = new Date().toISOString();
    }
    await saveWorkspace(ws);
    return { source: doc, chat };
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const admin = getSupabaseAdminClient();
  const userId = auth.user!.id;

  let storagePath: string | null = doc.storagePath || null;
  if (fileBuffer && doc.originalFileName && !storagePath) {
    storagePath = `${userId}/${doc.id}/${doc.originalFileName}`;
    const { error: upErr } = await admin.storage
      .from(STORAGE_BUCKET)
      .upload(storagePath, fileBuffer, {
        contentType: doc.mimeType,
        upsert: false,
      });
    if (upErr) {
      throw new Error(`Could not store file in private cloud storage: ${upErr.message}`);
    }
  }

  const { error: docErr } = await sb.from('documents').insert({
    id: doc.id,
    user_id: userId,
    collection_id: doc.collectionId || null,
    name: doc.name,
    kind: doc.kind,
    mime_type: doc.mimeType,
    size_bytes: doc.sizeBytes,
    status: doc.status,
    status_message: doc.statusMessage,
    warning: doc.warning || null,
    storage_path: storagePath,
    page_count: doc.pages.length,
  });

  if (docErr) {
    if (storagePath) {
      await admin.storage.from(STORAGE_BUCKET).remove([storagePath]);
    }
    throw new Error(docErr.message);
  }

  if (doc.pages.length > 0) {
    const pageRows = doc.pages.map((p) => ({
      document_id: doc.id,
      user_id: userId,
      page_number: p.pageNumber,
      page_label: p.pageLabel,
      text: p.text,
      spans: p.spans || null,
      has_exact_positions: p.hasExactPositions,
      is_scanned_or_empty: Boolean(p.isScannedOrEmpty),
      legibility_note: p.legibilityNote || null,
    }));
    const { error: pagesErr } = await sb.from('document_pages').insert(pageRows);
    if (pagesErr) throw new Error(pagesErr.message);
  }

  let updatedChat: ChatSession | undefined;
  const { data: chatRow } = await sb
    .from('chats')
    .select('*')
    .eq('id', chatId)
    .maybeSingle();

  if (chatRow) {
    const existingIds = (chatRow.selected_document_ids as string[]) || [];
    const nextIds = existingIds.includes(doc.id) ? existingIds : [...existingIds, doc.id];
    const now = new Date().toISOString();
    await sb
      .from('chats')
      .update({ selected_document_ids: nextIds, updated_at: now })
      .eq('id', chatId);
    const ws = await getWorkspace(auth);
    updatedChat = ws.chats.find((c) => c.id === chatId);
  }

  return { source: { ...doc, storagePath: storagePath || undefined }, chat: updatedChat };
}

export async function updateDocumentMetadata(
  auth: RequestAuth,
  docId: string,
  updates: { name?: string; collectionId?: string | null },
): Promise<void> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const doc = ws.sources.find((s) => s.id === docId);
    if (!doc) throw new Error('Document not found.');
    if (updates.name !== undefined) {
      const trimmed = updates.name.trim().slice(0, 120);
      if (trimmed) doc.name = trimmed;
    }
    if (updates.collectionId !== undefined) {
      doc.collectionId = updates.collectionId;
    }
    await saveWorkspace(ws);
    return;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const payload: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (updates.name !== undefined && updates.name.trim()) {
    payload.name = updates.name.trim().slice(0, 120);
  }
  if (updates.collectionId !== undefined) {
    payload.collection_id = updates.collectionId;
  }
  const { error } = await sb.from('documents').update(payload).eq('id', docId);
  if (error) throw new Error(error.message);
}

export async function deleteDocument(auth: RequestAuth, docId: string): Promise<void> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const idx = ws.sources.findIndex((s) => s.id === docId);
    if (idx === -1) throw new Error('Document not found.');
    ws.sources.splice(idx, 1);
    for (const chat of ws.chats) {
      chat.selectedSourceIds = chat.selectedSourceIds.filter((id) => id !== docId);
    }
    await deleteSourceFiles(auth.sessionKey, docId);
    await saveWorkspace(ws);
    return;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const admin = getSupabaseAdminClient();
  const { data: docRow } = await sb
    .from('documents')
    .select('storage_path')
    .eq('id', docId)
    .maybeSingle();

  if (!docRow) throw new Error('Document not found.');

  if (docRow.storage_path) {
    await admin.storage.from(STORAGE_BUCKET).remove([docRow.storage_path as string]);
  }
  await sb.from('documents').delete().eq('id', docId);

  // Remove from chats' selected_document_ids
  const { data: chatRows } = await sb.from('chats').select('id, selected_document_ids');
  for (const c of chatRows || []) {
    const ids = (c.selected_document_ids as string[]) || [];
    if (ids.includes(docId)) {
      await sb
        .from('chats')
        .update({ selected_document_ids: ids.filter((id) => id !== docId) })
        .eq('id', c.id);
    }
  }
}

export async function getPrivateFileBytes(
  auth: RequestAuth,
  docId: string,
): Promise<{ buffer: Buffer; mimeType: string; fileName: string }> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const source = ws.sources.find((s) => s.id === docId);
    if (!source) throw new Error('Source not found.');
    const filePath = getOriginalFilePath(auth.sessionKey, source);
    if (!filePath) throw new Error('Original file not available.');
    const buffer = await fs.readFile(filePath);
    return { buffer, mimeType: source.mimeType, fileName: source.name };
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const admin = getSupabaseAdminClient();
  const { data: docRow } = await sb
    .from('documents')
    .select('name, mime_type, storage_path')
    .eq('id', docId)
    .maybeSingle();

  if (!docRow || !docRow.storage_path) {
    throw new Error('Original file not available.');
  }

  const { data: blob, error } = await admin.storage
    .from(STORAGE_BUCKET)
    .download(docRow.storage_path as string);
  if (error || !blob) {
    throw new Error('Could not read file from private storage.');
  }
  const ab = await blob.arrayBuffer();
  return {
    buffer: Buffer.from(ab),
    mimeType: docRow.mime_type as string,
    fileName: docRow.name as string,
  };
}

export async function createNewChat(
  auth: RequestAuth,
  selectedSourceIds: string[],
): Promise<ChatSession> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const chat = createEmptyChat();
    chat.selectedSourceIds = selectedSourceIds.filter((id) =>
      ws.sources.some((s) => s.id === id),
    );
    ws.chats.unshift(chat);
    ws.activeChatId = chat.id;
    await saveWorkspace(ws);
    return chat;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const now = new Date().toISOString();
  const { data, error } = await sb
    .from('chats')
    .insert({
      user_id: auth.user!.id,
      title: 'New chat',
      selected_document_ids: selectedSourceIds,
      created_at: now,
      updated_at: now,
    })
    .select('*')
    .single();
  if (error || !data) throw new Error(error?.message || 'Could not create chat.');

  return {
    id: data.id as string,
    title: data.title as string,
    createdAt: data.created_at as string,
    updatedAt: data.updated_at as string,
    selectedSourceIds: (data.selected_document_ids as string[]) || [],
    messages: [],
  };
}

export async function updateChatSelectedSources(
  auth: RequestAuth,
  chatId: string,
  selectedSourceIds: string[],
): Promise<ChatSession> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const chat = ws.chats.find((c) => c.id === chatId);
    if (!chat) throw new Error('Chat not found.');
    const validIds = new Set(ws.sources.map((s) => s.id));
    chat.selectedSourceIds = [...new Set(selectedSourceIds.filter((id) => validIds.has(id)))];
    chat.updatedAt = new Date().toISOString();
    await saveWorkspace(ws);
    return chat;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const { error } = await sb
    .from('chats')
    .update({
      selected_document_ids: [...new Set(selectedSourceIds)],
      updated_at: new Date().toISOString(),
    })
    .eq('id', chatId);
  if (error) throw new Error(error.message);
  const ws = await getWorkspace(auth);
  const chat = ws.chats.find((c) => c.id === chatId);
  if (!chat) throw new Error('Chat not found.');
  return chat;
}

export async function appendChatExchange(
  auth: RequestAuth,
  chatId: string,
  userMsg: ChatMessage,
  assistantMsg: ChatMessage,
  newTitle?: string,
): Promise<ChatSession> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const chat = ws.chats.find((c) => c.id === chatId);
    if (!chat) throw new Error('Chat not found.');
    if (newTitle) chat.title = newTitle;
    chat.messages.push(userMsg, assistantMsg);
    chat.updatedAt = new Date().toISOString();
    await saveWorkspace(ws);
    return chat;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const userId = auth.user!.id;
  await sb.from('chat_messages').insert([
    {
      id: userMsg.id,
      chat_id: chatId,
      user_id: userId,
      role: 'user',
      content: userMsg.content,
      created_at: userMsg.createdAt,
    },
    {
      id: assistantMsg.id,
      chat_id: chatId,
      user_id: userId,
      role: 'assistant',
      content: assistantMsg.content,
      insufficient_evidence: Boolean(assistantMsg.insufficientEvidence),
      uncertainty_note: assistantMsg.uncertaintyNote || null,
      citations: assistantMsg.citations || null,
      study_note: assistantMsg.studyNote || null,
      source_ids_used: assistantMsg.sourceIdsUsed || null,
      created_at: assistantMsg.createdAt,
    },
  ]);

  const updatePayload: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (newTitle) updatePayload.title = newTitle;
  await sb.from('chats').update(updatePayload).eq('id', chatId);

  const ws = await getWorkspace(auth);
  const chat = ws.chats.find((c) => c.id === chatId);
  if (!chat) throw new Error('Chat not found.');
  return chat;
}

export async function saveStudyNoteToMessage(
  auth: RequestAuth,
  chatId: string,
  messageId: string,
  studyNote: StudyNote,
): Promise<void> {
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    const chat = ws.chats.find((c) => c.id === chatId);
    const msg = chat?.messages.find((m) => m.id === messageId);
    if (msg) {
      msg.studyNote = studyNote;
      await saveWorkspace(ws);
    }
    return;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  await sb
    .from('chat_messages')
    .update({ study_note: studyNote })
    .eq('id', messageId)
    .eq('chat_id', chatId);
}

export async function checkAndIncrementUsage(
  auth: RequestAuth,
  kind: 'question' | 'upload',
): Promise<UsageInfo> {
  const today = getTodayDateKey();
  if (auth.mode === 'local') {
    const ws = await loadWorkspace(auth.sessionKey);
    if (kind === 'question') {
      if (ws.usage.questionCount >= config.dailyQuestionLimit) {
        throw new Error(
          `Daily question limit (${config.dailyQuestionLimit}) reached for today to prevent overuse.`,
        );
      }
      ws.usage.questionCount += 1;
    } else {
      if (ws.usage.uploadCount >= config.dailyUploadLimit) {
        throw new Error(
          `Daily upload limit (${config.dailyUploadLimit}) reached for today.`,
        );
      }
      ws.usage.uploadCount += 1;
    }
    await saveWorkspace(ws);
    return ws.usage;
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const userId = auth.user!.id;
  const { data: existing } = await sb
    .from('usage_counters')
    .select('*')
    .eq('user_id', userId)
    .eq('date_key', today)
    .maybeSingle();

  const qCount = Number(existing?.question_count || 0);
  const uCount = Number(existing?.upload_count || 0);

  if (kind === 'question' && qCount >= config.dailyQuestionLimit) {
    throw new Error(
      `Daily question limit (${config.dailyQuestionLimit}) reached for today to prevent overuse.`,
    );
  }
  if (kind === 'upload' && uCount >= config.dailyUploadLimit) {
    throw new Error(`Daily upload limit (${config.dailyUploadLimit}) reached for today.`);
  }

  const nextQ = kind === 'question' ? qCount + 1 : qCount;
  const nextU = kind === 'upload' ? uCount + 1 : uCount;

  await sb.from('usage_counters').upsert({
    user_id: userId,
    date_key: today,
    question_count: nextQ,
    upload_count: nextU,
    updated_at: new Date().toISOString(),
  });

  return {
    dateKey: today,
    questionCount: nextQ,
    questionLimit: config.dailyQuestionLimit,
    uploadCount: nextU,
    uploadLimit: config.dailyUploadLimit,
  };
}

export async function deleteAllAccountData(auth: RequestAuth): Promise<UserWorkspace> {
  if (auth.mode === 'local') {
    await deleteAllSessionData(auth.sessionKey);
    return loadWorkspace();
  }

  const sb = getSupabaseUserClient(auth.accessToken!);
  const admin = getSupabaseAdminClient();
  const { data: docs } = await sb.from('documents').select('storage_path');
  const paths = (docs || [])
    .map((d) => d.storage_path as string | null)
    .filter((p): p is string => Boolean(p));
  if (paths.length > 0) {
    await admin.storage.from(STORAGE_BUCKET).remove(paths);
  }

  await Promise.all([
    sb.from('chat_messages').delete().eq('user_id', auth.user!.id),
    sb.from('chats').delete().eq('user_id', auth.user!.id),
    sb.from('document_pages').delete().eq('user_id', auth.user!.id),
    sb.from('documents').delete().eq('user_id', auth.user!.id),
    sb.from('collections').delete().eq('user_id', auth.user!.id),
    sb.from('usage_counters').delete().eq('user_id', auth.user!.id),
  ]);

  return getWorkspace(auth);
}
