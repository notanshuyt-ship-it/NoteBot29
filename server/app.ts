import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import {
  config,
  isModelConfigured,
  isSupabaseConfigured,
  isVisionConfigured,
} from './config.js';
import { createDemoSources, generateDemoAnswer } from './demoData.js';
import { extractNoteContent, extractSourceContent } from './extractors.js';
import {
  checkAndImprovePassage,
  generateGroundedAnswer,
  generateStudyNote,
  type CheckImproveAction,
} from './llm.js';
import {
  appendChatExchange,
  checkAndIncrementUsage,
  createCollection,
  createNewChat,
  createSignedUploadTarget,
  deleteAllAccountData,
  deleteCollection,
  deleteDocument,
  downloadFromPrivateStorage,
  getPrivateFileBytes,
  getWorkspace,
  removeFromPrivateStorage,
  renameCollection,
  resolveRequestAuth,
  saveNewDocument,
  saveStudyNoteToMessage,
  updateChatSelectedSources,
  updateDocumentMetadata,
  type RequestAuth,
} from './repository.js';
import {
  resolveFollowUpQuery,
  retrieveRelevantPassages,
} from './retrieval.js';
import { loadWorkspace, saveWorkspace } from './storage.js';
import { getSupabaseAnonClient } from './supabaseClient.js';
import type { ChatMessage, SourceDocument } from './types.js';
import { sanitizeFileName, validateUploadedFile } from './validators.js';

export const app = express();
app.use(express.json({ limit: '2mb' }));

// Security headers
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
});

// Simple per-session burst throttle for AI endpoints
const askTimestamps = new Map<string, number[]>();
function checkBurstThrottle(key: string, maxPerMinute = 15): boolean {
  const now = Date.now();
  const windowStart = now - 60_000;
  const list = (askTimestamps.get(key) || []).filter((t) => t > windowStart);
  if (list.length >= maxPerMinute) {
    askTimestamps.set(key, list);
    return false;
  }
  list.push(now);
  askTimestamps.set(key, list);
  return true;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.maxFileSizeBytes + 1024 * 1024,
  },
});

interface AuthedRequest extends Request {
  auth?: RequestAuth;
  requestId?: string;
}

// Attach a short request ID for log correlation (no secrets/body logged)
app.use((req: AuthedRequest, res, next) => {
  const requestId = crypto.randomUUID().slice(0, 8);
  req.requestId = requestId;
  res.setHeader('x-notbot-request-id', requestId);
  next();
});

async function withAuth(
  req: AuthedRequest,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const authorization = req.headers.authorization;
    const sessionKey =
      (req.headers['x-notbot-session'] as string | undefined) ||
      (req.query.session as string | undefined);
    const auth = await resolveRequestAuth({ authorization, sessionKey });
    req.auth = auth;
    if (auth.mode === 'local') {
      res.setHeader('x-notbot-session', auth.sessionKey);
    }
    next();
  } catch (err) {
    next(err);
  }
}

function summarizeSource(src: SourceDocument) {
  return {
    id: src.id,
    name: src.name,
    kind: src.kind,
    mimeType: src.mimeType,
    sizeBytes: src.sizeBytes,
    status: src.status,
    statusMessage: src.statusMessage,
    warning: src.warning,
    createdAt: src.createdAt,
    collectionId: src.collectionId ?? null,
    pageCount: src.pageCount,
    pages: src.pages.map((p) => ({
      pageNumber: p.pageNumber,
      pageLabel: p.pageLabel,
      hasExactPositions: p.hasExactPositions,
      legibilityNote: p.legibilityNote,
      previewSnippet: p.text.slice(0, 180),
    })),
  };
}

// Health & capabilities
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    provider: config.modelProvider,
    modelName:
      config.modelProvider === 'gemini' ? config.geminiModel : config.openaiModel,
    modelConfigured: isModelConfigured(),
    visionConfigured: isVisionConfigured(),
    supabaseConfigured: isSupabaseConfigured(),
    isVercel: config.isVercel,
    maxFileSizeMb: config.maxFileSizeMb,
    dailyQuestionLimit: config.dailyQuestionLimit,
    dailyUploadLimit: config.dailyUploadLimit,
  });
});

// Supabase Auth routes
app.post('/api/auth/signup', async (req, res) => {
  if (!isSupabaseConfigured()) {
    res.status(400).json({ error: 'Cloud sign-in (Supabase) is not configured yet.' });
    return;
  }
  const email = String(req.body?.email || '').trim();
  const password = String(req.body?.password || '');
  if (!email || password.length < 6) {
    res.status(400).json({
      error: 'Enter a valid email and a password of at least 6 characters.',
    });
    return;
  }

  const sb = getSupabaseAnonClient();
  const { data, error } = await sb.auth.signUp({ email, password });
  if (error) {
    res.status(400).json({ error: error.message });
    return;
  }
  res.json({
    user: data.user ? { id: data.user.id, email: data.user.email || email } : null,
    accessToken: data.session?.access_token || null,
    needsEmailConfirmation: !data.session,
  });
});

app.post('/api/auth/signin', async (req, res) => {
  if (!isSupabaseConfigured()) {
    res.status(400).json({ error: 'Cloud sign-in (Supabase) is not configured yet.' });
    return;
  }
  const email = String(req.body?.email || '').trim();
  const password = String(req.body?.password || '');
  if (!email || !password) {
    res.status(400).json({ error: 'Enter your email and password.' });
    return;
  }

  const sb = getSupabaseAnonClient();
  const { data, error } = await sb.auth.signInWithPassword({ email, password });
  if (error || !data.session || !data.user) {
    res.status(401).json({ error: error?.message || 'Invalid email or password.' });
    return;
  }
  res.json({
    user: { id: data.user.id, email: data.user.email || email },
    accessToken: data.session.access_token,
  });
});

// Workspace
app.get('/api/workspace', withAuth, async (req: AuthedRequest, res) => {
  const ws = await getWorkspace(req.auth!);
  res.json({
    mode: req.auth!.mode,
    sessionKey: ws.sessionKey,
    user: ws.user || null,
    collections: ws.collections,
    sources: ws.sources.map(summarizeSource),
    chats: ws.chats,
    activeChatId: ws.activeChatId,
    usage: ws.usage,
  });
});

// Demo Library loader (kept separate from real cloud accounts if desired, or adds clearly labeled [Demo] items)
app.post('/api/demo/load', withAuth, async (req: AuthedRequest, res) => {
  const auth = req.auth!;
  const ws = await getWorkspace(auth);
  const demoDocs = createDemoSources();
  const chatId = String(req.body?.chatId || ws.activeChatId);

  const createdSources = [];
  for (const doc of demoDocs) {
    const saved = await saveNewDocument(auth, doc, null, chatId);
    createdSources.push(summarizeSource(saved.source));
  }

  const updated = await getWorkspace(auth);
  res.status(201).json({
    sources: createdSources,
    chats: updated.chats,
    activeChatId: chatId,
  });
});

// Collections / Folders
app.post('/api/collections', withAuth, async (req: AuthedRequest, res) => {
  try {
    const col = await createCollection(req.auth!, String(req.body?.name || ''));
    res.status(201).json({ collection: col });
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Could not create folder.',
    });
  }
});

app.patch('/api/collections/:collectionId', withAuth, async (req: AuthedRequest, res) => {
  try {
    const col = await renameCollection(
      req.auth!,
      String(req.params.collectionId),
      String(req.body?.name || ''),
    );
    res.json({ collection: col });
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Could not rename folder.',
    });
  }
});

app.delete('/api/collections/:collectionId', withAuth, async (req: AuthedRequest, res) => {
  const mode = req.query.mode === 'delete_docs' ? 'delete_docs' : 'unfile';
  const deletedDocIds = await deleteCollection(
    req.auth!,
    String(req.params.collectionId),
    mode,
  );
  res.json({ ok: true, deletedDocIds });
});

// Direct-to-Supabase signed upload URL (Step 1 of cloud upload)
app.post('/api/sources/upload-url', withAuth, async (req: AuthedRequest, res) => {
  const auth = req.auth!;
  if (!isSupabaseConfigured() || auth.mode !== 'supabase') {
    res.status(401).json({
      error: 'Please sign in to upload documents to your private cloud library.',
    });
    return;
  }

  const fileName = sanitizeFileName(String(req.body?.fileName || 'document'));
  const sizeBytes = Number(req.body?.sizeBytes || 0);
  if (sizeBytes <= 0) {
    res.status(400).json({ error: `"${fileName}" is empty.` });
    return;
  }
  if (sizeBytes > config.maxFileSizeBytes) {
    res.status(400).json({
      error: `"${fileName}" is too large (limit is ${config.maxFileSizeMb} MB).`,
    });
    return;
  }

  try {
    await checkAndIncrementUsage(auth, 'upload');
    const target = await createSignedUploadTarget(auth, fileName);
    res.json({ ...target, safeName: fileName });
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Could not prepare upload.';
    res.status(/limit/i.test(msg) ? 429 : 400).json({ error: msg });
  }
});

// Ingest after direct-to-Supabase upload (Step 2: validate magic bytes, extract, index)
app.post('/api/sources/ingest', withAuth, async (req: AuthedRequest, res) => {
  const auth = req.auth!;
  if (!isSupabaseConfigured() || auth.mode !== 'supabase' || !auth.user) {
    res.status(401).json({ error: 'Sign in required.' });
    return;
  }

  const documentId = String(req.body?.documentId || '');
  const storagePath = String(req.body?.storagePath || '');
  const safeName = sanitizeFileName(String(req.body?.fileName || 'document'));
  const sizeBytes = Number(req.body?.sizeBytes || 0);
  const collectionId = (req.body?.collectionId as string | undefined) || null;

  if (!documentId || !storagePath.startsWith(`${auth.user.id}/`)) {
    res.status(403).json({ error: 'Invalid upload path for this account.' });
    return;
  }

  try {
    const buffer = await downloadFromPrivateStorage(storagePath);
    const validation = validateUploadedFile(buffer, safeName);
    if (!validation.valid || !validation.kind || !validation.detectedMime) {
      await removeFromPrivateStorage(storagePath);
      res.status(400).json({ error: validation.error || 'Invalid file.' });
      return;
    }

    const extraction = await extractSourceContent(
      buffer,
      validation.kind,
      validation.detectedMime,
    );

    const ws = await getWorkspace(auth);
    const chatId = (req.body?.chatId as string | undefined) || ws.activeChatId;

    const doc: SourceDocument = {
      id: documentId,
      name: safeName,
      kind: validation.kind,
      mimeType: validation.detectedMime,
      sizeBytes: sizeBytes || buffer.length,
      status: extraction.status,
      statusMessage: extraction.statusMessage,
      warning: extraction.warning,
      createdAt: new Date().toISOString(),
      collectionId,
      originalFileName: safeName,
      storagePath,
      pageCount: extraction.pages.length,
      pages: extraction.pages,
    };

    if (extraction.status === 'error') {
      // Keep original file & save error status so user can inspect or retry
      await saveNewDocument(auth, doc, null, chatId);
      res.status(422).json({
        error: extraction.statusMessage,
        status: 'error',
        source: summarizeSource(doc),
      });
      return;
    }

    const result = await saveNewDocument(auth, doc, null, chatId);
    res.status(201).json({ source: summarizeSource(result.source), chat: result.chat });
  } catch (err: unknown) {
    res.status(500).json({
      error: err instanceof Error ? err.message : 'Could not process uploaded file.',
    });
  }
});

// Upload file source (Local mode or fallback)
app.post(
  '/api/sources/upload',
  withAuth,
  upload.single('file'),
  async (req: AuthedRequest, res) => {
    const auth = req.auth!;
    if (isSupabaseConfigured() && config.isVercel && auth.mode !== 'supabase') {
      res.status(401).json({
        error: 'Please sign in to upload documents to your private cloud library.',
      });
      return;
    }
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'Please choose a file to upload.' });
      return;
    }

    try {
      await checkAndIncrementUsage(auth, 'upload');
    } catch (err: unknown) {
      res.status(429).json({ error: err instanceof Error ? err.message : 'Upload limit reached.' });
      return;
    }

    const safeName = sanitizeFileName(file.originalname);
    const validation = validateUploadedFile(file.buffer, safeName);
    if (!validation.valid || !validation.kind || !validation.detectedMime) {
      res.status(400).json({ error: validation.error || 'Invalid file.' });
      return;
    }

    const extraction = await extractSourceContent(
      file.buffer,
      validation.kind,
      validation.detectedMime,
    );

    if (extraction.status === 'error') {
      res.status(422).json({ error: extraction.statusMessage, status: 'error' });
      return;
    }

    const ws = await getWorkspace(auth);
    const chatId = (req.body?.chatId as string | undefined) || ws.activeChatId;
    const collectionId = (req.body?.collectionId as string | undefined) || null;

    const doc: SourceDocument = {
      id: crypto.randomUUID(),
      name: safeName,
      kind: validation.kind,
      mimeType: validation.detectedMime,
      sizeBytes: file.size,
      status: extraction.status,
      statusMessage: extraction.statusMessage,
      warning: extraction.warning,
      createdAt: new Date().toISOString(),
      collectionId,
      originalFileName: safeName,
      pageCount: extraction.pages.length,
      pages: extraction.pages,
    };

    const result = await saveNewDocument(auth, doc, file.buffer, chatId);
    res.status(201).json({ source: summarizeSource(result.source), chat: result.chat });
  },
);

// Add pasted note
app.post('/api/sources/note', withAuth, async (req: AuthedRequest, res) => {
  const auth = req.auth!;
  const title = String(req.body?.title || '').trim() || 'Untitled note';
  const content = String(req.body?.content || '');
  const collectionId = (req.body?.collectionId as string | undefined) || null;

  const extraction = extractNoteContent(content);
  if (extraction.status === 'error') {
    res.status(400).json({ error: extraction.statusMessage });
    return;
  }

  const ws = await getWorkspace(auth);
  const chatId = String(req.body?.chatId || ws.activeChatId);

  const doc: SourceDocument = {
    id: crypto.randomUUID(),
    name: title.slice(0, 120),
    kind: 'note',
    mimeType: 'text/plain',
    sizeBytes: Buffer.byteLength(content, 'utf-8'),
    status: extraction.status,
    statusMessage: extraction.statusMessage,
    createdAt: new Date().toISOString(),
    collectionId,
    pageCount: extraction.pages.length,
    pages: extraction.pages,
  };

  const result = await saveNewDocument(auth, doc, null, chatId);
  res.status(201).json({ source: summarizeSource(result.source), chat: result.chat });
});

// Rename or move document to collection
app.patch('/api/sources/:sourceId', withAuth, async (req: AuthedRequest, res) => {
  try {
    await updateDocumentMetadata(req.auth!, String(req.params.sourceId), {
      name: typeof req.body?.name === 'string' ? req.body.name : undefined,
      collectionId:
        req.body?.collectionId !== undefined
          ? (req.body.collectionId as string | null)
          : undefined,
    });
    res.json({ ok: true });
  } catch (err: unknown) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Could not update document.',
    });
  }
});

// Delete document
app.delete('/api/sources/:sourceId', withAuth, async (req: AuthedRequest, res) => {
  try {
    await deleteDocument(req.auth!, String(req.params.sourceId));
    res.json({ ok: true, sourceId: String(req.params.sourceId) });
  } catch (err: unknown) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Not found.' });
  }
});

// Protected original file stream (never public)
app.get('/api/sources/:sourceId/file', withAuth, async (req: AuthedRequest, res) => {
  try {
    const file = await getPrivateFileBytes(req.auth!, String(req.params.sourceId));
    res.setHeader('Content-Type', file.mimeType);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(file.buffer);
  } catch (err: unknown) {
    res.status(404).json({
      error: err instanceof Error ? err.message : 'Original file could not be found.',
    });
  }
});

// Page text detail
app.get(
  '/api/sources/:sourceId/page/:pageNumber',
  withAuth,
  async (req: AuthedRequest, res) => {
    const ws = await getWorkspace(req.auth!);
    const source = ws.sources.find((s) => s.id === String(req.params.sourceId));
    if (!source) {
      res.status(404).json({ error: 'Source not found.' });
      return;
    }

    const pageNum = Number(req.params.pageNumber);
    const page = source.pages.find((p) => p.pageNumber === pageNum);
    if (!page) {
      res.status(404).json({ error: 'Page not found.' });
      return;
    }

    res.json({
      sourceId: source.id,
      sourceName: source.name,
      sourceKind: source.kind,
      pageNumber: page.pageNumber,
      pageLabel: page.pageLabel,
      text: page.text,
      hasExactPositions: page.hasExactPositions,
      legibilityNote: page.legibilityNote,
    });
  },
);

// Chats
app.post('/api/chats', withAuth, async (req: AuthedRequest, res) => {
  const selectedIds = Array.isArray(req.body?.selectedSourceIds)
    ? (req.body.selectedSourceIds as string[])
    : [];
  const chat = await createNewChat(req.auth!, selectedIds);
  res.status(201).json({ chat, activeChatId: chat.id });
});

app.post('/api/chats/:chatId/select', withAuth, async (req: AuthedRequest, res) => {
  if (req.auth!.mode === 'local') {
    const ws = await loadWorkspace(req.auth!.sessionKey);
    const chat = ws.chats.find((c) => c.id === String(req.params.chatId));
    if (!chat) {
      res.status(404).json({ error: 'Chat not found.' });
      return;
    }
    ws.activeChatId = chat.id;
    await saveWorkspace(ws);
  }
  res.json({ activeChatId: String(req.params.chatId) });
});

app.patch('/api/chats/:chatId/sources', withAuth, async (req: AuthedRequest, res) => {
  try {
    const ids = Array.isArray(req.body?.selectedSourceIds)
      ? (req.body.selectedSourceIds as string[])
      : [];
    const chat = await updateChatSelectedSources(
      req.auth!,
      String(req.params.chatId),
      ids,
    );
    res.json({ chat });
  } catch (err: unknown) {
    res.status(404).json({ error: err instanceof Error ? err.message : 'Chat not found.' });
  }
});

// Ask question (grounded only in selected sources; supports Demo Mode when no API key)
app.post('/api/chats/:chatId/ask', withAuth, async (req: AuthedRequest, res) => {
  const auth = req.auth!;
  if (!checkBurstThrottle(auth.sessionKey)) {
    res.status(429).json({
      error: 'You are sending questions very quickly. Please wait a moment and try again.',
    });
    return;
  }

  const ws = await getWorkspace(auth);
  const chat = ws.chats.find((c) => c.id === String(req.params.chatId));
  if (!chat) {
    res.status(404).json({ error: 'Chat not found.' });
    return;
  }

  const question = String(req.body?.question || '').trim();
  if (!question) {
    res.status(400).json({ error: 'Please enter a question.' });
    return;
  }

  const selectedSources = ws.sources.filter(
    (s) => chat.selectedSourceIds.includes(s.id) && s.status !== 'error',
  );
  if (selectedSources.length === 0) {
    res.status(400).json({
      error: 'Select or upload at least one document, image, or note for this chat first.',
    });
    return;
  }

  try {
    const usage = await checkAndIncrementUsage(auth, 'question');
    const useDemo = !isModelConfigured() || Boolean(req.body?.demoMode);

    let answerPayload: {
      answer: string;
      insufficientEvidence: boolean;
      uncertaintyNote?: string;
      citations: ChatMessage['citations'];
      studyNote?: ChatMessage['studyNote'];
      isDemo?: boolean;
    };

    if (useDemo) {
      const demo = generateDemoAnswer(question, selectedSources);
      answerPayload = demo;
    } else {
      const resolved = resolveFollowUpQuery(question, chat.messages);
      const passages = retrieveRelevantPassages(
        selectedSources,
        resolved.retrievalQuery,
      );
      const live = await generateGroundedAnswer({
        question,
        selectedSources,
        passages,
        history: chat.messages,
      });
      answerPayload = live;
    }

    const now = new Date().toISOString();
    const userMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'user',
      content: question,
      createdAt: now,
    };
    const assistantMsg: ChatMessage = {
      id: crypto.randomUUID(),
      role: 'assistant',
      content: answerPayload.answer,
      createdAt: new Date().toISOString(),
      insufficientEvidence: answerPayload.insufficientEvidence,
      uncertaintyNote: answerPayload.uncertaintyNote,
      citations: answerPayload.citations,
      studyNote: answerPayload.studyNote,
      sourceIdsUsed: [
        ...new Set((answerPayload.citations || []).map((c) => c.sourceId)),
      ],
      isDemo: answerPayload.isDemo,
    };

    const newTitle =
      chat.messages.length === 0
        ? question.length > 44
          ? `${question.slice(0, 44)}…`
          : question
        : undefined;

    const updatedChat = await appendChatExchange(
      auth,
      chat.id,
      userMsg,
      assistantMsg,
      newTitle,
    );

    res.json({ chat: updatedChat, assistantMessage: assistantMsg, usage });
  } catch (err: unknown) {
    const message =
      err instanceof Error
        ? err.message
        : 'Something went wrong while preparing your answer.';
    const status = /limit|quota|429/i.test(message) ? 429 : 502;
    res.status(status).json({ error: message });
  }
});

// Generate optional Study View explanation (separate from original source)
app.post(
  '/api/chats/:chatId/messages/:messageId/study-note',
  withAuth,
  async (req: AuthedRequest, res) => {
    const auth = req.auth!;
    const ws = await getWorkspace(auth);
    const chat = ws.chats.find((c) => c.id === String(req.params.chatId));
    if (!chat) {
      res.status(404).json({ error: 'Chat not found.' });
      return;
    }
    const msgIdx = chat.messages.findIndex((m) => m.id === String(req.params.messageId));
    const msg = chat.messages[msgIdx];
    if (!msg || msg.role !== 'assistant' || !msg.citations?.length) {
      res.status(400).json({ error: 'Study View requires an answer with citations.' });
      return;
    }

    if (msg.studyNote) {
      res.json({ studyNote: msg.studyNote });
      return;
    }

    const userQuestion =
      msgIdx > 0 && chat.messages[msgIdx - 1]?.role === 'user'
        ? chat.messages[msgIdx - 1].content
        : chat.title;

    try {
      const studyNote = isModelConfigured()
        ? await generateStudyNote({
            question: userQuestion,
            answer: msg.content,
            citations: msg.citations,
          })
        : {
            keyIdea: msg.content,
            memoryTip: `Focus on the highlighted quote in ${msg.citations[0].sourceName} (${msg.citations[0].pageLabel}).`,
            generatedAt: new Date().toISOString(),
            isDemo: true,
          };

      await saveStudyNoteToMessage(auth, chat.id, msg.id, studyNote);
      res.json({ studyNote });
    } catch (err: unknown) {
      res.status(502).json({
        error: err instanceof Error ? err.message : 'Could not generate study note.',
      });
    }
  },
);

// Optional user-triggered Check and Improve (never runs automatically in normal Q&A)
app.post('/api/check-improve', withAuth, async (req: AuthedRequest, res) => {
  const auth = req.auth!;
  if (!checkBurstThrottle(auth.sessionKey)) {
    res.status(429).json({
      error: 'You are sending requests very quickly. Please wait a moment and try again.',
    });
    return;
  }

  const action = String(req.body?.action || '') as CheckImproveAction;
  if (!['simplify', 'improve', 'fact_check'].includes(action)) {
    res.status(400).json({ error: 'Choose simplify, improve, or fact_check.' });
    return;
  }

  let passage = String(req.body?.passage || '').trim();
  let sourceName = String(req.body?.sourceName || '').trim() || 'Selected notes';
  let pageLabel = String(req.body?.pageLabel || '').trim() || 'Passage';

  const sourceId = req.body?.sourceId ? String(req.body.sourceId) : '';
  const pageNumber = req.body?.pageNumber ? Number(req.body.pageNumber) : 0;

  if (sourceId && pageNumber > 0) {
    const ws = await getWorkspace(auth);
    const src = ws.sources.find((s) => s.id === sourceId);
    const page = src?.pages.find((p) => p.pageNumber === pageNumber);
    if (src && page) {
      sourceName = src.name;
      pageLabel = page.pageLabel;
      if (!passage) {
        passage = page.text.slice(0, 2200);
      }
    }
  }

  if (!passage) {
    res.status(400).json({ error: 'Please select or enter a passage to check or improve.' });
    return;
  }

  try {
    const usage = await checkAndIncrementUsage(auth, 'question');
    const result = await checkAndImprovePassage({
      action,
      passage: passage.slice(0, 2400),
      sourceName,
      pageLabel,
    });
    res.json({ result, usage });
  } catch (err: unknown) {
    const message =
      err instanceof Error ? err.message : 'Could not complete Check and Improve.';
    res.status(/limit|quota|429/i.test(message) ? 429 : 502).json({ error: message });
  }
});

// Delete all user files, extracted text, and chats
app.delete('/api/data', withAuth, async (req: AuthedRequest, res) => {
  const fresh = await deleteAllAccountData(req.auth!);
  if (req.auth!.mode === 'local') {
    res.setHeader('x-notbot-session', fresh.sessionKey);
  }
  res.json({
    mode: req.auth!.mode,
    sessionKey: fresh.sessionKey,
    user: fresh.user || null,
    collections: fresh.collections,
    sources: [],
    chats: fresh.chats,
    activeChatId: fresh.activeChatId,
    usage: fresh.usage,
  });
});

function redactSecrets(text: string): string {
  return text
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, 'Bearer [REDACTED]');
}

// Error handler
app.use((err: unknown, req: AuthedRequest, res: Response, _next: NextFunction) => {
  const requestId = req.requestId || crypto.randomUUID().slice(0, 8);
  const rawMessage = err instanceof Error ? err.message : 'Unexpected server error.';
  const safeMessage = redactSecrets(rawMessage);
  console.error(`[Notbot ${requestId}] ${req.method} ${req.path} -> 500: ${safeMessage}`);

  let userMessage = safeMessage;
  if (/relation .* does not exist|schema/i.test(safeMessage)) {
    userMessage =
      'Database tables are missing in Supabase. Run supabase/migrations/001_notbot_schema.sql in the Supabase SQL Editor.';
  } else if (/jwt|token|not authorized|permission denied/i.test(safeMessage)) {
    userMessage = 'Your session expired or lacks permission. Please sign in again.';
  } else if (/timeout|ETIMEDOUT|ECONNRESET/i.test(safeMessage)) {
    userMessage = 'The service timed out. Please try again in a moment.';
  }

  res.status(500).json({ error: userMessage, requestId });
});
