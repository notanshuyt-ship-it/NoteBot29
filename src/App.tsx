import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Download,
  FileText,
  Folder,
  FolderPlus,
  History,
  Image as ImageIcon,
  Languages,
  Loader2,
  LogIn,
  LogOut,
  Menu,
  MessageSquarePlus,
  Mic,
  MicOff,
  Monitor,
  Moon,
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  SearchCheck,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  StickyNote,
  Sun,
  Trash2,
  Upload,
  User,
  X,
} from 'lucide-react';
import {
  addNoteSource,
  askQuestion,
  createChat,
  createCollection,
  deleteAllData,
  deleteCollection,
  deleteSource,
  fetchHealth,
  fetchWorkspace,
  generateStudyNote,
  loadDemoLibrary,
  renameCollection,
  selectChat,
  signIn,
  signOut,
  signUp,
  updateChatSources,
  updateSource,
  uploadFileWithProgress,
} from './api';
import {
  CheckImproveModal,
  type CheckImproveInitialTarget,
} from './components/CheckImproveModal';
import { NotbotLogo } from './components/NotbotLogo';
import {
  SourcePreviewModal,
  SourcePreviewPanel,
  type PageGroup,
} from './components/SourcePreview';
import { DICTATION_LANGUAGES } from './constants/languages';
import type {
  AuthUser,
  ChatMessage,
  ChatSession,
  Collection,
  HealthInfo,
  SourceSummary,
  UsageInfo,
} from './types';

type UploadStep =
  | 'waiting'
  | 'uploading'
  | 'processing'
  | 'indexing'
  | 'ready'
  | 'failed'
  | 'cancelled';

interface UploadQueueItem {
  id: string;
  file: File;
  name: string;
  typeLabel: string;
  sizeBytes: number;
  status: UploadStep;
  progress: number;
  error?: string;
  collectionId: string | null;
  chatId: string;
  abortFn?: () => void;
}

type ThemePref = 'system' | 'light' | 'dark';
type UiLang = 'en' | 'hi';

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
}

interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

function getSpeechRecognitionCtor(): (new () => SpeechRecognitionLike) | null {
  const w = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return w.SpeechRecognition || w.webkitSpeechRecognition || null;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileTypeLabel(fileName: string): string {
  const ext = fileName.split('.').pop()?.toUpperCase();
  return ext && ext.length <= 5 ? ext : 'FILE';
}

function SourceIcon({ kind }: { kind: SourceSummary['kind'] }) {
  if (kind === 'image') return <ImageIcon size={15} aria-hidden="true" />;
  if (kind === 'note') return <StickyNote size={15} aria-hidden="true" />;
  return <FileText size={15} aria-hidden="true" />;
}

function exportStudyCopy(question: string, msg: ChatMessage) {
  const lines: string[] = [
    '# Notbot Study Copy',
    '',
    `> **Note:** Notbot’s explanation and study tips below are AI-generated study aids kept separate from your original source documents.`,
    '',
    `## Question`,
    question,
    '',
    `## Answer`,
    msg.content,
    '',
  ];

  if (msg.studyNote) {
    lines.push(
      `## Study View (Notbot Addition)`,
      `- **Key Idea:** ${msg.studyNote.keyIdea}`,
      `- **Memory Tip:** ${msg.studyNote.memoryTip}`,
      '',
    );
  }

  if (msg.citations?.length) {
    lines.push('## Original Source Quotes');
    msg.citations.forEach((c, idx) => {
      lines.push(`- **[${idx + 1}] ${c.sourceName} (${c.pageLabel}):** "${c.quote}"`);
    });
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `notbot-study-note-${new Date().toISOString().slice(0, 10)}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

const UI_COPY: Record<UiLang, { welcomeTitle: string; askPlaceholder: string; newChat: string }> = {
  en: {
    welcomeTitle: 'Study with your own sources',
    askPlaceholder: 'Ask a question about your selected sources…',
    newChat: 'New chat',
  },
  hi: {
    welcomeTitle: 'अपने नोट्स और दस्तावेज़ों से पढ़ाई करें',
    askPlaceholder: 'अपने चुने हुए स्रोतों से प्रश्न पूछें…',
    newChat: 'नई चैट',
  },
};

export default function App() {
  const [health, setHealth] = useState<HealthInfo | null>(null);
  const [mode, setMode] = useState<'supabase' | 'local'>('local');
  const [user, setUser] = useState<AuthUser | null>(null);
  const [collections, setCollections] = useState<Collection[]>([]);
  const [sources, setSources] = useState<SourceSummary[]>([]);
  const [chats, setChats] = useState<ChatSession[]>([]);
  const [activeChatId, setActiveChatId] = useState<string>('');
  const [usage, setUsage] = useState<UsageInfo | null>(null);
  const [initialLoading, setInitialLoading] = useState(true);

  // Persistent Settings (stored in localStorage)
  const [themePref, setThemePref] = useState<ThemePref>(
    () => (localStorage.getItem('notbot_theme') as ThemePref) || 'system',
  );
  const [uiLang, setUiLang] = useState<UiLang>(
    () => (localStorage.getItem('notbot_ui_lang') as UiLang) || 'en',
  );
  const [dictationLang, setDictationLang] = useState<string>(
    () => localStorage.getItem('notbot_dictation_lang') || DICTATION_LANGUAGES[0].code,
  );
  const [defaultFolder, setDefaultFolder] = useState<string>(
    () => localStorage.getItem('notbot_default_folder') || 'all',
  );

  // Sidebar & Library state
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'library' | 'chats' | 'settings'>('library');
  const [librarySearch, setLibrarySearch] = useState('');
  const [activeCollectionFilter, setActiveCollectionFilter] = useState<string>(
    () => localStorage.getItem('notbot_default_folder') || 'all',
  );

  // Folder creation / rename / delete modals
  const [folderFormOpen, setFolderFormOpen] = useState(false);
  const [newFolderName, setNewFolderName] = useState('');
  const [folderError, setFolderError] = useState<string | null>(null);
  const [renamingFolderId, setRenamingFolderId] = useState<string | null>(null);
  const [renameFolderText, setRenameFolderText] = useState('');
  const [deletingFolder, setDeletingFolder] = useState<Collection | null>(null);

  // Document rename
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState('');

  // Chat & composer state
  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<{ message: string; retryText: string } | null>(
    null,
  );
  const [studyOpenMap, setStudyOpenMap] = useState<Record<string, boolean>>({});
  const [studyLoadingId, setStudyLoadingId] = useState<string | null>(null);

  // Real Upload Queue
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const [uploadBanner, setUploadBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [savingNote, setSavingNote] = useState(false);

  // Confirm Delete All Data
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);

  // Auth modal
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authMode, setAuthMode] = useState<'signin' | 'signup'>('signin');
  const [authEmail, setAuthEmail] = useState('');
  const [authPassword, setAuthPassword] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authInfo, setAuthInfo] = useState<string | null>(null);
  const [authBusy, setAuthBusy] = useState(false);

  // Preview modal
  const [expandedPreview, setExpandedPreview] = useState<PageGroup | null>(null);
  const [activePreviewKeys, setActivePreviewKeys] = useState<Record<string, string>>({});

  // Check & Improve modal
  const [checkImproveOpen, setCheckImproveOpen] = useState(false);
  const [checkImproveTarget, setCheckImproveTarget] =
    useState<CheckImproveInitialTarget | null>(null);

  // Voice dictation state
  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextBeforeVoiceRef = useRef('');

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const allFilesInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const plusWrapRef = useRef<HTMLDivElement | null>(null);

  const [libraryDragActive, setLibraryDragActive] = useState(false);
  const [plusDragActive, setPlusDragActive] = useState(false);

  // Prevent browser from opening dropped files outside drop zones
  useEffect(() => {
    const prevent = (e: DragEvent) => {
      e.preventDefault();
    };
    window.addEventListener('dragover', prevent);
    window.addEventListener('drop', prevent);
    return () => {
      window.removeEventListener('dragover', prevent);
      window.removeEventListener('drop', prevent);
    };
  }, []);

  // Apply theme preference
  useEffect(() => {
    localStorage.setItem('notbot_theme', themePref);
    const root = document.documentElement;
    if (themePref === 'system') {
      const dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
      root.setAttribute('data-theme', dark ? 'dark' : 'light');
    } else {
      root.setAttribute('data-theme', themePref);
    }
  }, [themePref]);

  useEffect(() => {
    localStorage.setItem('notbot_ui_lang', uiLang);
  }, [uiLang]);

  useEffect(() => {
    localStorage.setItem('notbot_dictation_lang', dictationLang);
  }, [dictationLang]);

  useEffect(() => {
    localStorage.setItem('notbot_default_folder', defaultFolder);
  }, [defaultFolder]);

  const activeChat = useMemo(
    () => chats.find((c) => c.id === activeChatId) || chats[0] || null,
    [chats, activeChatId],
  );

  const selectedSources = useMemo(() => {
    if (!activeChat) return [];
    const set = new Set(activeChat.selectedSourceIds);
    return sources.filter((s) => set.has(s.id));
  }, [sources, activeChat]);

  const filteredLibrarySources = useMemo(() => {
    const q = librarySearch.trim().toLowerCase();
    return sources.filter((s) => {
      if (activeCollectionFilter !== 'all') {
        if (activeCollectionFilter === 'unfiled' && s.collectionId) return false;
        if (
          activeCollectionFilter !== 'unfiled' &&
          s.collectionId !== activeCollectionFilter
        ) {
          return false;
        }
      }
      if (!q) return true;
      return (
        s.name.toLowerCase().includes(q) ||
        s.pages.some((p) => p.previewSnippet.toLowerCase().includes(q))
      );
    });
  }, [sources, librarySearch, activeCollectionFilter]);

  const refreshAll = useCallback(async () => {
    const [h, ws] = await Promise.all([fetchHealth(), fetchWorkspace()]);
    setHealth(h);
    setMode(ws.mode);
    setUser(ws.user);
    setCollections(ws.collections);
    setSources(ws.sources);
    setChats(ws.chats);
    setActiveChatId(ws.activeChatId);
    setUsage(ws.usage);
  }, []);

  useEffect(() => {
    refreshAll()
      .catch((err: unknown) => {
        setUploadBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Could not connect to Notbot server.',
        });
      })
      .finally(() => setInitialLoading(false));

    if (window.innerWidth < 860) {
      setSidebarOpen(false);
    }
  }, [refreshAll]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeChat?.messages.length, asking]);

  useEffect(() => {
    function handleOutsideClick(e: MouseEvent) {
      if (
        plusMenuOpen &&
        plusWrapRef.current &&
        !plusWrapRef.current.contains(e.target as Node)
      ) {
        setPlusMenuOpen(false);
      }
    }
    document.addEventListener('mousedown', handleOutsideClick);
    return () => document.removeEventListener('mousedown', handleOutsideClick);
  }, [plusMenuOpen]);

  function updateQueueItem(id: string, patch: Partial<UploadQueueItem>) {
    setUploadQueue((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  }

  async function processQueueItem(item: UploadQueueItem) {
    const uploadMode: 'supabase' | 'local' = health?.supabaseConfigured
      ? 'supabase'
      : 'local';

    updateQueueItem(item.id, { status: 'uploading', progress: 0, error: undefined });

    try {
      const res = await uploadFileWithProgress({
        mode: uploadMode,
        file: item.file,
        chatId: item.chatId,
        collectionId: item.collectionId,
        onProgress: (pct) => updateQueueItem(item.id, { progress: pct }),
        onStage: (stage) => updateQueueItem(item.id, { status: stage }),
        registerAbort: (abortFn) => updateQueueItem(item.id, { abortFn }),
      });

      updateQueueItem(item.id, { status: 'ready', progress: 100 });
      setSources((prev) => [res.source, ...prev]);
      if (res.chat) {
        setChats((prev) => prev.map((c) => (c.id === res.chat!.id ? res.chat! : c)));
      }
      setUploadBanner({
        type: 'success',
        text: `${res.source.name} saved and ready (${res.source.statusMessage}).`,
      });
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : `Could not upload "${item.name}".`;
      if (msg === 'CANCELLED') {
        updateQueueItem(item.id, { status: 'cancelled', error: 'Upload cancelled.' });
      } else {
        updateQueueItem(item.id, { status: 'failed', error: msg });
      }
    }
  }

  function handleFilesSelected(files: FileList | null) {
    if (!files || files.length === 0 || !activeChat) return;
    setPlusMenuOpen(false);
    setUploadBanner(null);

    if (health?.supabaseConfigured && !user) {
      setAuthModalOpen(true);
      setUploadBanner({
        type: 'error',
        text: 'Please sign in first to save uploads to your private cloud library.',
      });
      return;
    }

    const targetCol =
      activeCollectionFilter !== 'all' && activeCollectionFilter !== 'unfiled'
        ? activeCollectionFilter
        : null;

    const newItems: UploadQueueItem[] = [];
    for (const file of Array.from(files)) {
      const alreadyActive = uploadQueue.some(
        (q) =>
          q.name === file.name &&
          q.sizeBytes === file.size &&
          ['waiting', 'uploading', 'processing', 'indexing'].includes(q.status),
      );
      if (alreadyActive) continue;

      newItems.push({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file,
        name: file.name,
        typeLabel: getFileTypeLabel(file.name),
        sizeBytes: file.size,
        status: 'waiting',
        progress: 0,
        collectionId: targetCol,
        chatId: activeChat.id,
      });
    }

    if (newItems.length === 0) return;
    setUploadQueue((prev) => [...newItems, ...prev]);
    newItems.forEach((item) => {
      void processQueueItem(item);
    });
  }

  async function handleSaveNote(e: React.FormEvent) {
    e.preventDefault();
    if (!activeChat || !noteContent.trim() || savingNote) return;
    setSavingNote(true);
    setUploadBanner(null);
    const targetCol =
      activeCollectionFilter !== 'all' && activeCollectionFilter !== 'unfiled'
        ? activeCollectionFilter
        : null;
    try {
      const res = await addNoteSource(noteTitle.trim(), noteContent, activeChat.id, targetCol);
      setSources((prev) => [res.source, ...prev]);
      if (res.chat) {
        setChats((prev) => prev.map((c) => (c.id === res.chat!.id ? res.chat! : c)));
      }
      setNoteTitle('');
      setNoteContent('');
      setNoteModalOpen(false);
      setUploadBanner({
        type: 'success',
        text: `Added note "${res.source.name}".`,
      });
    } catch (err: unknown) {
      setUploadBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not save note.',
      });
    } finally {
      setSavingNote(false);
    }
  }

  async function handleLoadDemo() {
    if (!activeChat) return;
    const res = await loadDemoLibrary(activeChat.id);
    setSources((prev) => [...res.sources, ...prev]);
    setChats(res.chats);
    setUploadBanner({
      type: 'success',
      text: 'Loaded sample Demo Library notes. Try asking about mitochondria or Gutenberg!',
    });
  }

  async function handleCreateFolder(e: React.FormEvent) {
    e.preventDefault();
    setFolderError(null);
    const trimmed = newFolderName.trim();
    if (!trimmed) {
      setFolderError('Please enter a folder name.');
      return;
    }
    if (collections.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
      setFolderError(`A folder named "${trimmed}" already exists.`);
      return;
    }
    try {
      const res = await createCollection(trimmed);
      setCollections((prev) => [...prev, res.collection]);
      setNewFolderName('');
      setFolderFormOpen(false);
      setActiveCollectionFilter(res.collection.id);
    } catch (err: unknown) {
      setFolderError(err instanceof Error ? err.message : 'Could not create folder.');
    }
  }

  async function handleRenameFolderSubmit(colId: string) {
    const trimmed = renameFolderText.trim();
    if (!trimmed) {
      setRenamingFolderId(null);
      return;
    }
    try {
      const res = await renameCollection(colId, trimmed);
      setCollections((prev) => prev.map((c) => (c.id === colId ? res.collection : c)));
      setRenamingFolderId(null);
      setFolderError(null);
    } catch (err: unknown) {
      setFolderError(err instanceof Error ? err.message : 'Could not rename folder.');
    }
  }

  async function handleConfirmDeleteFolder(deleteMode: 'unfile' | 'delete_docs') {
    if (!deletingFolder) return;
    const colId = deletingFolder.id;
    const res = await deleteCollection(colId, deleteMode);
    setCollections((prev) => prev.filter((c) => c.id !== colId));
    if (deleteMode === 'delete_docs') {
      const delSet = new Set(res.deletedDocIds);
      setSources((prev) => prev.filter((s) => !delSet.has(s.id) && s.collectionId !== colId));
      setChats((prev) =>
        prev.map((c) => ({
          ...c,
          selectedSourceIds: c.selectedSourceIds.filter((id) => !delSet.has(id)),
        })),
      );
    } else {
      setSources((prev) =>
        prev.map((s) => (s.collectionId === colId ? { ...s, collectionId: null } : s)),
      );
    }
    if (activeCollectionFilter === colId) setActiveCollectionFilter('all');
    if (defaultFolder === colId) setDefaultFolder('all');
    setDeletingFolder(null);
  }

  async function handleRenameSubmit(sourceId: string) {
    const trimmed = renameText.trim();
    if (!trimmed) {
      setRenamingId(null);
      return;
    }
    await updateSource(sourceId, { name: trimmed });
    setSources((prev) => prev.map((s) => (s.id === sourceId ? { ...s, name: trimmed } : s)));
    setRenamingId(null);
  }

  async function handleMoveFolder(sourceId: string, collectionId: string | null) {
    await updateSource(sourceId, { collectionId });
    setSources((prev) =>
      prev.map((s) => (s.id === sourceId ? { ...s, collectionId } : s)),
    );
  }

  async function handleToggleSource(sourceId: string) {
    if (!activeChat) return;
    const exists = activeChat.selectedSourceIds.includes(sourceId);
    const nextIds = exists
      ? activeChat.selectedSourceIds.filter((id) => id !== sourceId)
      : [...activeChat.selectedSourceIds, sourceId];

    setChats((prev) =>
      prev.map((c) => (c.id === activeChat.id ? { ...c, selectedSourceIds: nextIds } : c)),
    );
    try {
      const res = await updateChatSources(activeChat.id, nextIds);
      setChats((prev) => prev.map((c) => (c.id === res.chat.id ? res.chat : c)));
    } catch {
      setChats((prev) => prev.map((c) => (c.id === activeChat.id ? activeChat : c)));
    }
  }

  async function handleRemoveSource(sourceId: string) {
    try {
      await deleteSource(sourceId);
      setSources((prev) => prev.filter((s) => s.id !== sourceId));
      setChats((prev) =>
        prev.map((c) => ({
          ...c,
          selectedSourceIds: c.selectedSourceIds.filter((id) => id !== sourceId),
        })),
      );
    } catch (err: unknown) {
      setUploadBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not remove source.',
      });
    }
  }

  async function handleNewChat(useSelected = true) {
    const ids = useSelected
      ? activeChat?.selectedSourceIds ||
        sources.filter((s) => s.status !== 'error').map((s) => s.id)
      : [];
    const res = await createChat(ids);
    setChats((prev) => [res.chat, ...prev]);
    setActiveChatId(res.activeChatId);
    setAskError(null);
  }

  async function handleSwitchChat(chatId: string) {
    await selectChat(chatId);
    setActiveChatId(chatId);
    setAskError(null);
  }

  async function submitQuestion(textToAsk: string) {
    if (!activeChat || asking) return;
    const trimmed = textToAsk.trim();
    if (!trimmed) return;

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
    }

    setAsking(true);
    setAskError(null);
    setQuestion('');

    try {
      const res = await askQuestion(activeChat.id, trimmed, !health?.modelConfigured);
      setChats((prev) => prev.map((c) => (c.id === res.chat.id ? res.chat : c)));
      if (res.usage) setUsage(res.usage);
    } catch (err: unknown) {
      setQuestion(trimmed);
      setAskError({
        message:
          err instanceof Error
            ? err.message
            : 'Could not get an answer right now. Please try again.',
        retryText: trimmed,
      });
    } finally {
      setAsking(false);
    }
  }

  async function handleToggleStudyView(msg: ChatMessage) {
    if (!activeChat) return;
    const nextOpen = !studyOpenMap[msg.id];
    setStudyOpenMap((prev) => ({ ...prev, [msg.id]: nextOpen }));

    if (nextOpen && !msg.studyNote) {
      setStudyLoadingId(msg.id);
      try {
        const res = await generateStudyNote(activeChat.id, msg.id);
        setChats((prev) =>
          prev.map((c) =>
            c.id === activeChat.id
              ? {
                  ...c,
                  messages: c.messages.map((m) =>
                    m.id === msg.id ? { ...m, studyNote: res.studyNote } : m,
                  ),
                }
              : c,
          ),
        );
      } catch (err: unknown) {
        setUploadBanner({
          type: 'error',
          text: err instanceof Error ? err.message : 'Could not load Study View.',
        });
      } finally {
        setStudyLoadingId(null);
      }
    }
  }

  function handleToggleVoice() {
    setVoiceNotice(null);
    const Ctor = getSpeechRecognitionCtor();
    if (!Ctor) {
      setVoiceNotice(
        'Voice dictation isn’t supported in this browser. You can type your question below.',
      );
      return;
    }

    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const recognition = new Ctor();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang =
      dictationLang === 'auto' ? navigator.language || 'en-US' : dictationLang;
    baseTextBeforeVoiceRef.current = question.trim() ? `${question.trim()} ` : '';

    recognition.onresult = (event) => {
      let transcript = '';
      for (let i = 0; i < event.results.length; i++) {
        transcript += event.results[i][0].transcript;
      }
      setQuestion(baseTextBeforeVoiceRef.current + transcript);
    };

    recognition.onerror = (ev) => {
      setListening(false);
      if (ev.error === 'not-allowed') {
        setVoiceNotice('Microphone access was blocked. Allow microphone permission to dictate.');
      } else if (ev.error === 'language-not-supported') {
        setVoiceNotice(
          `Your browser doesn’t support speech recognition for ${dictationLang}. Try English or type directly.`,
        );
      } else {
        setVoiceNotice('Voice dictation stopped. Review or edit your text below.');
      }
    };

    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    recognition.start();
    setListening(true);
  }

  async function handleAuthSubmit(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthInfo(null);
    setAuthBusy(true);
    try {
      if (authMode === 'signup') {
        const res = await signUp(authEmail, authPassword);
        if (res.needsEmailConfirmation) {
          setAuthInfo('Account created! Check your email to confirm, then sign in.');
          setAuthBusy(false);
          return;
        }
      } else {
        await signIn(authEmail, authPassword);
      }
      await refreshAll();
      setAuthModalOpen(false);
      setAuthEmail('');
      setAuthPassword('');
    } catch (err: unknown) {
      setAuthError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setAuthBusy(false);
    }
  }

  async function handleSignOut() {
    signOut();
    await refreshAll();
  }

  async function handleDeleteAllData() {
    const fresh = await deleteAllData();
    setCollections(fresh.collections);
    setSources(fresh.sources);
    setChats(fresh.chats);
    setActiveChatId(fresh.activeChatId);
    setUsage(fresh.usage);
    setAskError(null);
    setQuestion('');
    setConfirmDeleteAll(false);
    setUploadBanner({
      type: 'success',
      text: 'All uploaded files, extracted text, and chats have been deleted.',
    });
  }

  const copy = UI_COPY[uiLang];
  const currentFolderObj = collections.find((c) => c.id === activeCollectionFilter) || null;

  return (
    <div className="nb-shell">
      {/* Compact Sidebar */}
      <aside
        className={`nb-sidebar ${sidebarOpen ? 'is-open' : 'is-closed'}`}
        aria-label="Library, chats, and settings"
      >
        <div className="nb-sidebar-top">
          <div className="nb-brand">
            <NotbotLogo size={34} />
            <div>
              <h1 className="nb-title">Notbot</h1>
              <span className="nb-mode-pill">
                {mode === 'supabase' && user ? 'Cloud Sync' : 'Local Mode'}
              </span>
            </div>
          </div>
          <button
            type="button"
            className="nb-icon-btn nb-mobile-only"
            onClick={() => setSidebarOpen(false)}
            aria-label="Close sidebar"
          >
            <X size={18} />
          </button>
        </div>

        <nav className="nb-sidebar-tabs" aria-label="Sidebar sections">
          <button
            type="button"
            className={`nb-side-tab ${sidebarTab === 'library' ? 'is-active' : ''}`}
            onClick={() => setSidebarTab('library')}
          >
            <BookOpen size={15} />
            <span>Library</span>
          </button>
          <button
            type="button"
            className={`nb-side-tab ${sidebarTab === 'chats' ? 'is-active' : ''}`}
            onClick={() => setSidebarTab('chats')}
          >
            <History size={15} />
            <span>Chats</span>
          </button>
          <button
            type="button"
            className={`nb-side-tab ${sidebarTab === 'settings' ? 'is-active' : ''}`}
            onClick={() => setSidebarTab('settings')}
          >
            <Settings size={15} />
            <span>Settings</span>
          </button>
        </nav>

        <div className="nb-sidebar-body">
          {sidebarTab === 'library' && (
            <div className="nb-lib-panel">
              <div className="nb-lib-header-row">
                <div className="nb-search-box" style={{ flex: 1 }}>
                  <Search size={14} aria-hidden="true" />
                  <input
                    type="search"
                    value={librarySearch}
                    onChange={(e) => setLibrarySearch(e.target.value)}
                    placeholder="Search library…"
                    aria-label="Search library documents"
                  />
                </div>
                <button
                  type="button"
                  className="nb-btn nb-btn-soft nb-btn-sm"
                  onClick={() => {
                    setFolderFormOpen((v) => !v);
                    setFolderError(null);
                  }}
                  aria-expanded={folderFormOpen}
                  aria-label="Add folder"
                  title="Create a new folder"
                >
                  <FolderPlus size={15} />
                  <span>+</span>
                </button>
              </div>

              {/* Inline Add-Folder Form */}
              {folderFormOpen && (
                <form className="nb-folder-popover" onSubmit={handleCreateFolder}>
                  <label className="nb-muted-sm" htmlFor="nb-new-folder-input">
                    Create folder
                  </label>
                  <div className="nb-new-folder">
                    <input
                      id="nb-new-folder-input"
                      type="text"
                      value={newFolderName}
                      autoFocus
                      onChange={(e) => {
                        setNewFolderName(e.target.value);
                        setFolderError(null);
                      }}
                      placeholder="e.g. Biology, History"
                    />
                    <button type="submit" className="nb-btn nb-btn-primary nb-btn-sm">
                      Add
                    </button>
                    <button
                      type="button"
                      className="nb-btn nb-btn-soft nb-btn-sm"
                      onClick={() => {
                        setFolderFormOpen(false);
                        setFolderError(null);
                      }}
                    >
                      Cancel
                    </button>
                  </div>
                  {folderError && <div className="nb-field-error">{folderError}</div>}
                </form>
              )}

              {/* Collections / Folders */}
              <div className="nb-folder-row">
                <button
                  type="button"
                  className={`nb-folder-chip ${activeCollectionFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setActiveCollectionFilter('all')}
                >
                  All ({sources.length})
                </button>
                <button
                  type="button"
                  className={`nb-folder-chip ${activeCollectionFilter === 'unfiled' ? 'is-active' : ''}`}
                  onClick={() => setActiveCollectionFilter('unfiled')}
                >
                  Unfiled
                </button>
                {collections.map((col) => (
                  <span key={col.id} className="nb-folder-chip-wrap">
                    {renamingFolderId === col.id ? (
                      <input
                        type="text"
                        className="nb-rename-input"
                        value={renameFolderText}
                        autoFocus
                        onChange={(e) => setRenameFolderText(e.target.value)}
                        onBlur={() => handleRenameFolderSubmit(col.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') handleRenameFolderSubmit(col.id);
                          if (e.key === 'Escape') setRenamingFolderId(null);
                        }}
                        aria-label={`Rename folder ${col.name}`}
                      />
                    ) : (
                      <>
                        <button
                          type="button"
                          className={`nb-folder-chip ${activeCollectionFilter === col.id ? 'is-active' : ''}`}
                          onClick={() => setActiveCollectionFilter(col.id)}
                        >
                          <Folder size={12} />
                          <span>{col.name}</span>
                        </button>
                        <button
                          type="button"
                          className="nb-folder-del"
                          onClick={() => {
                            setRenamingFolderId(col.id);
                            setRenameFolderText(col.name);
                          }}
                          aria-label={`Rename folder ${col.name}`}
                          title="Rename folder"
                        >
                          <Pencil size={10} />
                        </button>
                        <button
                          type="button"
                          className="nb-folder-del"
                          onClick={() => setDeletingFolder(col)}
                          aria-label={`Delete folder ${col.name}`}
                          title="Delete folder"
                        >
                          <X size={11} />
                        </button>
                      </>
                    )}
                  </span>
                ))}
              </div>

              {currentFolderObj && (
                <div className="nb-folder-banner">
                  <Folder size={13} />
                  <span>Viewing folder: <strong>{currentFolderObj.name}</strong></span>
                </div>
              )}

              {/* Library Drag-and-Drop Zone */}
              <div
                className={`nb-drop-zone ${libraryDragActive ? 'is-drag-active' : ''}`}
                role="button"
                tabIndex={0}
                aria-label="Drop files here to upload, or press Enter to browse"
                onClick={() => allFilesInputRef.current?.click()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    allFilesInputRef.current?.click();
                  }
                }}
                onDragEnter={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setLibraryDragActive(true);
                }}
                onDragOver={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setLibraryDragActive(true);
                }}
                onDragLeave={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setLibraryDragActive(false);
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setLibraryDragActive(false);
                  if (e.dataTransfer?.files?.length) {
                    handleFilesSelected(e.dataTransfer.files);
                  }
                }}
              >
                <Upload size={16} aria-hidden="true" />
                <div>
                  <strong>Drop files here</strong> or browse
                </div>
                <span className="nb-muted-sm">
                  PDF, DOCX, TXT, MD, PNG, JPG · Max {health?.maxFileSizeMb || 20} MB
                </span>
              </div>

              {/* Upload Queue with Real Progress */}
              {uploadQueue.length > 0 && (
                <div className="nb-upload-queue" aria-label="Upload progress">
                  {uploadQueue.map((item) => (
                    <div key={item.id} className={`nb-queue-card is-${item.status}`}>
                      <div className="nb-queue-top">
                        <span className="nb-queue-name" title={item.name}>
                          {item.name}
                        </span>
                        <span className="nb-queue-badge">{item.typeLabel}</span>
                      </div>
                      <div className="nb-queue-meta">
                        <span>{formatBytes(item.sizeBytes)}</span>
                        <span>·</span>
                        <span>
                          {item.status === 'waiting' && 'Waiting…'}
                          {item.status === 'uploading' && `Uploading ${item.progress}%`}
                          {item.status === 'processing' && 'Processing…'}
                          {item.status === 'indexing' && 'Indexing…'}
                          {item.status === 'ready' && 'Ready'}
                          {item.status === 'failed' && 'Failed'}
                          {item.status === 'cancelled' && 'Cancelled'}
                        </span>
                      </div>
                      {['uploading', 'processing', 'indexing'].includes(item.status) && (
                        <div className="nb-progress-track">
                          <div
                            className="nb-progress-fill"
                            style={{ width: `${item.progress}%` }}
                          />
                        </div>
                      )}
                      {item.error && <div className="nb-field-error">{item.error}</div>}
                      <div className="nb-queue-actions">
                        {item.status === 'uploading' && item.abortFn && (
                          <button
                            type="button"
                            className="nb-btn nb-btn-soft nb-btn-xs"
                            onClick={() => item.abortFn?.()}
                          >
                            Cancel
                          </button>
                        )}
                        {(item.status === 'failed' || item.status === 'cancelled') && (
                          <button
                            type="button"
                            className="nb-btn nb-btn-soft nb-btn-xs"
                            onClick={() => void processQueueItem(item)}
                          >
                            <RotateCcw size={11} /> Retry
                          </button>
                        )}
                        {['ready', 'failed', 'cancelled'].includes(item.status) && (
                          <button
                            type="button"
                            className="nb-btn nb-btn-soft nb-btn-xs"
                            onClick={() =>
                              setUploadQueue((prev) => prev.filter((q) => q.id !== item.id))
                            }
                          >
                            Dismiss
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="nb-lib-list">
                {filteredLibrarySources.length === 0 ? (
                  <div className="nb-lib-empty">
                    <NotbotLogo size={36} />
                    <p>No documents here yet.</p>
                    <p className="nb-muted-sm">
                      PDF, DOCX, TXT, MD, PNG, JPG · Max {health?.maxFileSizeMb || 20} MB
                    </p>
                    <button
                      type="button"
                      className="nb-btn nb-btn-soft"
                      onClick={handleLoadDemo}
                    >
                      <Sparkles size={14} />
                      <span>Try Demo Library</span>
                    </button>
                  </div>
                ) : (
                  filteredLibrarySources.map((src) => {
                    const checked = activeChat?.selectedSourceIds.includes(src.id) ?? false;
                    return (
                      <div
                        key={src.id}
                        className={`nb-lib-item ${checked ? 'is-selected' : ''}`}
                      >
                        <div className="nb-lib-item-top">
                          <label className="nb-lib-check">
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => handleToggleSource(src.id)}
                              aria-label={`Use ${src.name} in current chat`}
                            />
                            <SourceIcon kind={src.kind} />
                            {renamingId === src.id ? (
                              <input
                                type="text"
                                className="nb-rename-input"
                                value={renameText}
                                autoFocus
                                onChange={(e) => setRenameText(e.target.value)}
                                onBlur={() => handleRenameSubmit(src.id)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') handleRenameSubmit(src.id);
                                  if (e.key === 'Escape') setRenamingId(null);
                                }}
                              />
                            ) : (
                              <span className="nb-lib-name" title={src.name}>
                                {src.name}
                              </span>
                            )}
                          </label>
                          <div className="nb-lib-actions">
                            <button
                              type="button"
                              className="nb-icon-btn-sm"
                              onClick={() => {
                                setRenamingId(src.id);
                                setRenameText(src.name);
                              }}
                              aria-label={`Rename ${src.name}`}
                              title="Rename"
                            >
                              <Pencil size={12} />
                            </button>
                            <button
                              type="button"
                              className="nb-icon-btn-sm is-danger"
                              onClick={() => handleRemoveSource(src.id)}
                              aria-label={`Delete ${src.name}`}
                              title="Delete"
                            >
                              <Trash2 size={12} />
                            </button>
                          </div>
                        </div>

                        <div className="nb-lib-meta">
                          <span>{src.kind.toUpperCase()}</span>
                          <span>·</span>
                          <span>{src.statusMessage}</span>
                          <span>·</span>
                          <span>{new Date(src.createdAt).toLocaleDateString()}</span>
                        </div>

                        {collections.length > 0 && (
                          <select
                            className="nb-lib-folder-select"
                            value={src.collectionId || ''}
                            onChange={(e) =>
                              handleMoveFolder(src.id, e.target.value || null)
                            }
                            aria-label={`Folder for ${src.name}`}
                          >
                            <option value="">No folder (Unfiled)</option>
                            {collections.map((c) => (
                              <option key={c.id} value={c.id}>
                                Folder: {c.name}
                              </option>
                            ))}
                          </select>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}

          {sidebarTab === 'chats' && (
            <div className="nb-chats-panel">
              <button
                type="button"
                className="nb-btn nb-btn-primary nb-full-btn"
                onClick={() => handleNewChat(true)}
              >
                <MessageSquarePlus size={16} />
                <span>{copy.newChat}</span>
              </button>
              <div className="nb-history-list">
                {chats.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    className={`nb-history-item ${c.id === activeChat?.id ? 'is-active' : ''}`}
                    onClick={() => handleSwitchChat(c.id)}
                  >
                    <span className="nb-history-title">{c.title}</span>
                    <span className="nb-history-meta">
                      {c.messages.length} msg · {c.selectedSourceIds.length} source
                      {c.selectedSourceIds.length === 1 ? '' : 's'}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {sidebarTab === 'settings' && (
            <div className="nb-settings-panel">
              {/* 1. Profile */}
              <div className="nb-settings-card">
                <h3>
                  <User size={15} /> Profile
                </h3>
                {user ? (
                  <>
                    <p className="nb-muted-sm">
                      Signed in as <strong>{user.email}</strong> (Cloud Sync active).
                    </p>
                    <button
                      type="button"
                      className="nb-btn nb-btn-soft nb-full-btn"
                      onClick={handleSignOut}
                    >
                      <LogOut size={14} />
                      <span>Sign out</span>
                    </button>
                  </>
                ) : health?.supabaseConfigured ? (
                  <>
                    <p className="nb-muted-sm">
                      Sign in to sync your private library across devices.
                    </p>
                    <button
                      type="button"
                      className="nb-btn nb-btn-primary nb-full-btn"
                      onClick={() => setAuthModalOpen(true)}
                    >
                      <LogIn size={14} />
                      <span>Sign in / Create account</span>
                    </button>
                  </>
                ) : (
                  <p className="nb-muted-sm">
                    Cloud sign-in (Supabase) is not configured on this server. Using local browser
                    session.
                  </p>
                )}
              </div>

              {/* 2. Appearance */}
              <div className="nb-settings-card">
                <h3>
                  <Sun size={15} /> Appearance
                </h3>
                <div className="nb-seg-control" role="group" aria-label="Theme">
                  {(
                    [
                      { id: 'light', label: 'Light', icon: <Sun size={13} /> },
                      { id: 'dark', label: 'Dark', icon: <Moon size={13} /> },
                      { id: 'system', label: 'System', icon: <Monitor size={13} /> },
                    ] as const
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`nb-seg-btn ${themePref === t.id ? 'is-active' : ''}`}
                      onClick={() => setThemePref(t.id)}
                    >
                      {t.icon}
                      <span>{t.label}</span>
                    </button>
                  ))}
                </div>
              </div>

              {/* 3. Language & Voice */}
              <div className="nb-settings-card">
                <h3>
                  <Languages size={15} /> Language &amp; Voice
                </h3>
                <label className="nb-field">
                  <span>Interface language</span>
                  <select
                    value={uiLang}
                    onChange={(e) => setUiLang(e.target.value as UiLang)}
                  >
                    <option value="en">English</option>
                    <option value="hi">Hindi (हिन्दी)</option>
                  </select>
                </label>
                <label className="nb-field">
                  <span>Preferred voice dictation language</span>
                  <select
                    value={dictationLang}
                    onChange={(e) => setDictationLang(e.target.value)}
                  >
                    <option value="auto">Auto (Browser language)</option>
                    {DICTATION_LANGUAGES.map((l) => (
                      <option key={l.code} value={l.code}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* 4. Library Preferences */}
              <div className="nb-settings-card">
                <h3>
                  <BookOpen size={15} /> Library
                </h3>
                <label className="nb-field">
                  <span>Default folder on open</span>
                  <select
                    value={defaultFolder}
                    onChange={(e) => {
                      setDefaultFolder(e.target.value);
                      setActiveCollectionFilter(e.target.value);
                    }}
                  >
                    <option value="all">All documents</option>
                    <option value="unfiled">Unfiled</option>
                    {collections.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </label>
                <p className="nb-muted-sm">
                  Supported: PDF, DOCX, TXT, MD, PNG, JPG, Notes · Max{' '}
                  {health?.maxFileSizeMb || 20} MB per file.
                </p>
              </div>

              {/* 5. Usage & Service Status */}
              <div className="nb-settings-card">
                <h3>Usage &amp; Service Status</h3>
                <p className="nb-muted-sm">
                  AI Service:{' '}
                  <strong>
                    {health?.modelConfigured
                      ? `Connected (${health.modelName})`
                      : 'Demo Mode (no API key set)'}
                  </strong>
                </p>
                <p className="nb-muted-sm">
                  Cloud Storage:{' '}
                  <strong>
                    {health?.supabaseConfigured ? 'Supabase Private Bucket' : 'Local Disk'}
                  </strong>
                </p>
                {usage && (
                  <>
                    <p className="nb-muted-sm">
                      Questions today: <strong>{usage.questionCount}</strong> /{' '}
                      {usage.questionLimit}
                    </p>
                    <p className="nb-muted-sm">
                      Uploads today: <strong>{usage.uploadCount}</strong> / {usage.uploadLimit}
                    </p>
                  </>
                )}
              </div>

              {/* 6. Privacy & Data */}
              <div className="nb-settings-card">
                <h3>
                  <ShieldCheck size={15} /> Privacy &amp; Data
                </h3>
                <p className="nb-muted-sm">
                  Original files are stored privately and never modified. Only relevant passages
                  are sent to the server-side AI model.
                </p>
                <button
                  type="button"
                  className="nb-btn nb-btn-soft nb-full-btn"
                  onClick={handleLoadDemo}
                >
                  <Sparkles size={14} />
                  <span>Load Demo Library</span>
                </button>
                {!confirmDeleteAll ? (
                  <button
                    type="button"
                    className="nb-btn nb-btn-danger nb-full-btn"
                    onClick={() => setConfirmDeleteAll(true)}
                  >
                    <Trash2 size={14} />
                    <span>Delete all my data</span>
                  </button>
                ) : (
                  <div className="nb-confirm-box">
                    <p className="nb-muted-sm">
                      This permanently deletes all your files, extracted text, folders, and chats.
                    </p>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button
                        type="button"
                        className="nb-btn nb-btn-danger nb-btn-sm"
                        onClick={handleDeleteAllData}
                      >
                        Confirm delete
                      </button>
                      <button
                        type="button"
                        className="nb-btn nb-btn-soft nb-btn-sm"
                        onClick={() => setConfirmDeleteAll(false)}
                      >
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </aside>

      {/* Main Workspace */}
      <div className="nb-main">
        <header className="nb-header">
          <div className="nb-header-left">
            <button
              type="button"
              className="nb-icon-btn"
              onClick={() => setSidebarOpen((v) => !v)}
              aria-label={sidebarOpen ? 'Hide sidebar' : 'Show sidebar'}
            >
              <Menu size={20} />
            </button>
            <div>
              <div className="nb-active-sources-line">
                <strong>Active sources:</strong>{' '}
                {selectedSources.length > 0 ? (
                  <span>
                    {selectedSources.length} selected ({selectedSources.map((s) => s.name).join(', ')})
                  </span>
                ) : (
                  <span>None selected — pick from Library or tap +</span>
                )}
              </div>
            </div>
          </div>

          <div className="nb-header-actions">
            {health?.supabaseConfigured && !user && (
              <button
                type="button"
                className="nb-btn nb-btn-soft"
                onClick={() => setAuthModalOpen(true)}
              >
                <LogIn size={15} />
                <span>Sign in</span>
              </button>
            )}
            <button
              type="button"
              className="nb-btn nb-btn-soft"
              onClick={() => handleNewChat(true)}
            >
              <MessageSquarePlus size={15} />
              <span className="nb-hide-xs">{copy.newChat}</span>
            </button>
          </div>
        </header>

        {/* Demo / Missing API Key Banner */}
        {health && !health.modelConfigured && (
          <div className="nb-banner nb-banner-warn" role="status">
            <AlertTriangle size={16} />
            <span>
              <strong>Demo Mode:</strong> No live AI key is configured on the server. Sample answers
              are clearly marked as Demo Answers. Add <code>GEMINI_API_KEY</code> on the server for
              live AI answers.
            </span>
          </div>
        )}

        {uploadBanner && (
          <div className="nb-status-strip">
            <div
              className={`nb-inline-alert ${
                uploadBanner.type === 'error' ? 'is-error' : 'is-success'
              }`}
              role="status"
            >
              <span>{uploadBanner.text}</span>
              <button
                type="button"
                className="nb-icon-btn"
                onClick={() => setUploadBanner(null)}
                aria-label="Dismiss"
              >
                <X size={14} />
              </button>
            </div>
          </div>
        )}

        {/* Chat & Visual Answer Canvas */}
        <main className="nb-chat-area" aria-live="polite">
          {initialLoading ? (
            <div className="nb-empty-state">
              <NotbotLogo size={48} />
              <p>Opening Notbot…</p>
            </div>
          ) : !activeChat || activeChat.messages.length === 0 ? (
            <div className="nb-empty-state">
              <div className="nb-empty-card">
                <div style={{ marginBottom: 12, display: 'inline-block' }}>
                  <NotbotLogo size={52} />
                </div>
                <h2>{copy.welcomeTitle}</h2>
                <p>
                  Upload PDFs, Word docs, images of handwritten notes, or paste text (up to{' '}
                  {health?.maxFileSizeMb || 20} MB). Notbot answers only from your selected sources
                  and shows the exact highlighted page.
                </p>
                <div className="nb-empty-actions">
                  <button
                    type="button"
                    className="nb-btn nb-btn-primary"
                    onClick={() => docInputRef.current?.click()}
                  >
                    <Upload size={16} />
                    <span>Upload a document</span>
                  </button>
                  <button
                    type="button"
                    className="nb-btn nb-btn-soft"
                    onClick={() => imgInputRef.current?.click()}
                  >
                    <ImageIcon size={16} />
                    <span>Upload an image</span>
                  </button>
                  <button
                    type="button"
                    className="nb-btn nb-btn-soft"
                    onClick={() => setNoteModalOpen(true)}
                  >
                    <StickyNote size={16} />
                    <span>Add or paste notes</span>
                  </button>
                  <button
                    type="button"
                    className="nb-btn nb-btn-soft"
                    onClick={handleLoadDemo}
                  >
                    <Sparkles size={16} />
                    <span>Try Demo Library</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="nb-messages">
              {activeChat.messages.map((msg, idx) => {
                const hasCitations = Boolean(msg.citations && msg.citations.length > 0);
                const prevQuestion =
                  idx > 0 && activeChat.messages[idx - 1]?.role === 'user'
                    ? activeChat.messages[idx - 1].content
                    : activeChat.title;

                return (
                  <article
                    key={msg.id}
                    className={`nb-msg ${msg.role === 'user' ? 'nb-msg-user' : 'nb-msg-bot'}`}
                  >
                    {msg.role === 'user' ? (
                      <div className="nb-msg-bubble nb-user-bubble">
                        <div className="nb-msg-text">{msg.content}</div>
                      </div>
                    ) : (
                      <div
                        className={`nb-visual-answer ${hasCitations ? 'has-preview' : ''}`}
                      >
                        <div className="nb-answer-col">
                          <div className="nb-answer-head">
                            <span className="nb-msg-role">Notbot</span>
                            {msg.isDemo && (
                              <span className="nb-demo-badge">
                                Demo Answer (not from live AI)
                              </span>
                            )}
                          </div>

                          <div className="nb-msg-text">{msg.content}</div>

                          {msg.uncertaintyNote && (
                            <div className="nb-uncertainty-box">
                              <AlertTriangle size={15} />
                              <span>{msg.uncertaintyNote}</span>
                            </div>
                          )}

                          {hasCitations && (
                            <>
                              <div className="nb-citations-row" aria-label="Citations">
                                {msg.citations!.map((cit, cIdx) => (
                                  <button
                                    key={cit.id}
                                    type="button"
                                    className="nb-citation-chip"
                                    onClick={() => {
                                      const key = `${cit.sourceId}:${cit.pageNumber}`;
                                      setActivePreviewKeys((prev) => ({
                                        ...prev,
                                        [msg.id]: key,
                                      }));
                                    }}
                                  >
                                    <span className="nb-cit-num">[{cIdx + 1}]</span>
                                    <span>
                                      {cit.sourceName} · {cit.pageLabel}
                                    </span>
                                  </button>
                                ))}
                              </div>

                              <div className="nb-study-toolbar">
                                <button
                                  type="button"
                                  className={`nb-btn nb-btn-soft ${
                                    studyOpenMap[msg.id] ? 'is-active-pill' : ''
                                  }`}
                                  onClick={() => handleToggleStudyView(msg)}
                                  disabled={studyLoadingId === msg.id}
                                >
                                  <Sparkles size={14} />
                                  <span>
                                    {studyLoadingId === msg.id
                                      ? 'Preparing Study View…'
                                      : studyOpenMap[msg.id]
                                        ? 'Hide Study View'
                                        : 'Study View'}
                                  </span>
                                </button>

                                {studyOpenMap[msg.id] && (
                                  <>
                                    <button
                                      type="button"
                                      className="nb-btn nb-btn-soft"
                                      onClick={() => exportStudyCopy(prevQuestion, msg)}
                                    >
                                      <Download size={14} />
                                      <span>Save Study Copy</span>
                                    </button>
                                    <button
                                      type="button"
                                      className="nb-btn nb-btn-soft"
                                      onClick={() => window.print()}
                                    >
                                      <Printer size={14} />
                                      <span>Print PDF</span>
                                    </button>
                                  </>
                                )}
                                <button
                                  type="button"
                                  className="nb-btn nb-btn-soft"
                                  onClick={() => {
                                    const firstCit = msg.citations![0];
                                    setCheckImproveTarget({
                                      sourceId: firstCit.sourceId,
                                      sourceName: firstCit.sourceName,
                                      pageNumber: firstCit.pageNumber,
                                      pageLabel: firstCit.pageLabel,
                                      passage: firstCit.quote,
                                    });
                                    setCheckImproveOpen(true);
                                  }}
                                >
                                  <SearchCheck size={14} />
                                  <span>Check &amp; improve</span>
                                </button>
                              </div>

                              {studyOpenMap[msg.id] && msg.studyNote && (
                                <div className="nb-study-card">
                                  <div className="nb-study-label">
                                    Notbot Study Aid (new AI note — separate from original source)
                                  </div>
                                  <p>
                                    <strong>Key Idea:</strong> {msg.studyNote.keyIdea}
                                  </p>
                                  <p>
                                    <strong>Memory Tip:</strong> {msg.studyNote.memoryTip}
                                  </p>
                                </div>
                              )}
                            </>
                          )}
                        </div>

                        {hasCitations && (
                          <div className="nb-preview-col">
                            <SourcePreviewPanel
                              messageId={msg.id}
                              shortAnswer={msg.content}
                              citations={msg.citations!}
                              activeKey={activePreviewKeys[msg.id]}
                              onSelectKey={(key) =>
                                setActivePreviewKeys((prev) => ({ ...prev, [msg.id]: key }))
                              }
                              onExpand={(group) => setExpandedPreview(group)}
                            />
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}

              {asking && (
                <article className="nb-msg nb-msg-bot">
                  <div className="nb-msg-bubble nb-loading-bubble">
                    <Loader2 size={16} className="nb-spin" />
                    <span>Checking your selected sources…</span>
                  </div>
                </article>
              )}

              <div ref={chatEndRef} />
            </div>
          )}
        </main>

        {/* Bottom Composer */}
        <footer className="nb-composer-wrap">
          {askError && (
            <div className="nb-inline-alert is-error" role="alert" style={{ marginBottom: 8 }}>
              <span>{askError.message}</span>
              <button
                type="button"
                className="nb-btn nb-btn-soft"
                onClick={() => submitQuestion(askError.retryText)}
              >
                <RotateCcw size={14} />
                <span>Retry</span>
              </button>
            </div>
          )}

          {voiceNotice && (
            <div className="nb-voice-notice" role="status">
              <span>{voiceNotice}</span>
              <button
                type="button"
                className="nb-icon-btn"
                onClick={() => setVoiceNotice(null)}
                aria-label="Dismiss voice notice"
              >
                <X size={14} />
              </button>
            </div>
          )}

          <form
            className="nb-composer"
            onSubmit={(e) => {
              e.preventDefault();
              submitQuestion(question);
            }}
          >
            <input
              ref={docInputRef}
              type="file"
              accept=".pdf,.docx,.txt,.md,.csv,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
              multiple
              hidden
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={imgInputRef}
              type="file"
              accept="image/png,image/jpeg,.png,.jpg,.jpeg"
              multiple
              hidden
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />
            <input
              ref={allFilesInputRef}
              type="file"
              accept=".pdf,.docx,.txt,.md,.csv,.png,.jpg,.jpeg,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,image/png,image/jpeg"
              multiple
              hidden
              onChange={(e) => {
                handleFilesSelected(e.target.files);
                e.target.value = '';
              }}
            />

            <div
              className="nb-plus-anchor"
              ref={plusWrapRef}
              onDragOver={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setPlusDragActive(true);
                if (!plusMenuOpen) setPlusMenuOpen(true);
              }}
              onDragLeave={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setPlusDragActive(false);
              }}
              onDrop={(e) => {
                e.preventDefault();
                e.stopPropagation();
                setPlusDragActive(false);
                if (e.dataTransfer?.files?.length) {
                  handleFilesSelected(e.dataTransfer.files);
                }
              }}
            >
              {plusMenuOpen && (
                <div className="nb-glass-menu" role="menu" aria-label="Add source">
                  <button
                    type="button"
                    role="menuitem"
                    className="nb-glass-bubble"
                    onClick={() => docInputRef.current?.click()}
                  >
                    <Upload size={17} />
                    <span>Upload a document</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="nb-glass-bubble"
                    onClick={() => imgInputRef.current?.click()}
                  >
                    <ImageIcon size={17} />
                    <span>Upload an image</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="nb-glass-bubble"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setNoteModalOpen(true);
                    }}
                  >
                    <StickyNote size={17} />
                    <span>Add or paste notes</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="nb-glass-bubble"
                    onClick={() => {
                      setPlusMenuOpen(false);
                      setCheckImproveTarget(null);
                      setCheckImproveOpen(true);
                    }}
                  >
                    <SearchCheck size={17} />
                    <span>Check and improve</span>
                  </button>
                  <div
                    role="button"
                    tabIndex={0}
                    className={`nb-glass-drop ${plusDragActive ? 'is-drag-active' : ''}`}
                    onClick={() => allFilesInputRef.current?.click()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        allFilesInputRef.current?.click();
                      }
                    }}
                    aria-label="Drop files here or click to upload"
                  >
                    <Upload size={14} aria-hidden="true" />
                    <span>Drop files here (or browse)</span>
                  </div>
                </div>
              )}

              <button
                type="button"
                className={`nb-plus-btn ${plusMenuOpen ? 'is-open' : ''}`}
                onClick={() => setPlusMenuOpen((v) => !v)}
                aria-expanded={plusMenuOpen}
                aria-haspopup="menu"
                aria-label="Add document, image, or notes"
              >
                <Plus size={22} />
              </button>
            </div>

            <textarea
              className="nb-input"
              rows={1}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  submitQuestion(question);
                }
              }}
              placeholder={
                selectedSources.length > 0
                  ? copy.askPlaceholder
                  : 'Select a source or tap + to add documents…'
              }
              aria-label="Ask a question"
              disabled={asking}
            />

            <div className="nb-voice-group">
              <label className="nb-lang-select-wrap" title="Voice dictation language">
                <Languages size={14} aria-hidden="true" />
                <select
                  className="nb-lang-select"
                  value={dictationLang}
                  onChange={(e) => setDictationLang(e.target.value)}
                  aria-label="Dictation language"
                  disabled={listening || asking}
                >
                  <option value="auto">Auto</option>
                  {DICTATION_LANGUAGES.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.shortLabel}
                    </option>
                  ))}
                </select>
              </label>

              <button
                type="button"
                className={`nb-mic-btn ${listening ? 'is-listening' : ''}`}
                onClick={handleToggleVoice}
                aria-label={listening ? 'Stop voice dictation' : 'Start voice dictation'}
                title={
                  speechSupported
                    ? listening
                      ? 'Stop dictation'
                      : `Dictate (${dictationLang})`
                    : 'Voice dictation unavailable in this browser'
                }
                disabled={asking}
              >
                {listening ? <MicOff size={18} /> : <Mic size={18} />}
              </button>
            </div>

            <button
              type="submit"
              className="nb-send-btn"
              disabled={asking || !question.trim()}
              aria-label="Send question"
            >
              {asking ? <Loader2 size={18} className="nb-spin" /> : <Send size={18} />}
            </button>
          </form>
        </footer>
      </div>

      {/* Delete Folder Confirmation Modal */}
      {deletingFolder && (
        <div
          className="nb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Delete folder"
          onClick={() => setDeletingFolder(null)}
        >
          <div className="nb-modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="nb-modal-header">
              <h3>Delete folder “{deletingFolder.name}”?</h3>
              <button
                type="button"
                className="nb-icon-btn"
                onClick={() => setDeletingFolder(null)}
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </div>
            <div className="nb-modal-body">
              <p className="nb-muted-sm">
                Choose what should happen to any documents currently inside this folder:
              </p>
            </div>
            <div className="nb-modal-footer">
              <button
                type="button"
                className="nb-btn nb-btn-soft"
                onClick={() => handleConfirmDeleteFolder('unfile')}
              >
                Keep documents (move to Unfiled)
              </button>
              <button
                type="button"
                className="nb-btn nb-btn-danger"
                onClick={() => handleConfirmDeleteFolder('delete_docs')}
              >
                Delete folder &amp; its documents
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Paste Notes Modal */}
      {noteModalOpen && (
        <div
          className="nb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Add or paste notes"
          onClick={() => setNoteModalOpen(false)}
        >
          <form
            className="nb-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleSaveNote}
          >
            <div className="nb-modal-header">
              <h3>Add or paste notes</h3>
              <button
                type="button"
                className="nb-icon-btn"
                onClick={() => setNoteModalOpen(false)}
                aria-label="Close note dialog"
              >
                <X size={18} />
              </button>
            </div>

            <div className="nb-modal-body">
              <label className="nb-field">
                <span>Title (optional)</span>
                <input
                  type="text"
                  value={noteTitle}
                  onChange={(e) => setNoteTitle(e.target.value)}
                  placeholder="e.g., Biology Chapter 4"
                />
              </label>

              <label className="nb-field">
                <span>Notes</span>
                <textarea
                  rows={8}
                  required
                  value={noteContent}
                  onChange={(e) => setNoteContent(e.target.value)}
                  placeholder="Paste or type your study notes here…"
                />
              </label>
            </div>

            <div className="nb-modal-footer">
              <button
                type="button"
                className="nb-btn nb-btn-soft"
                onClick={() => setNoteModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="nb-btn nb-btn-primary"
                disabled={savingNote || !noteContent.trim()}
              >
                {savingNote ? 'Saving…' : 'Add to library'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Account Sign-In / Sign-Up Modal */}
      {authModalOpen && (
        <div
          className="nb-modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Sign in to Notbot"
          onClick={() => setAuthModalOpen(false)}
        >
          <form
            className="nb-modal-card"
            onClick={(e) => e.stopPropagation()}
            onSubmit={handleAuthSubmit}
          >
            <div className="nb-modal-header">
              <h3>{authMode === 'signin' ? 'Sign in to Notbot' : 'Create your account'}</h3>
              <button
                type="button"
                className="nb-icon-btn"
                onClick={() => setAuthModalOpen(false)}
                aria-label="Close sign-in dialog"
              >
                <X size={18} />
              </button>
            </div>

            <div className="nb-modal-body">
              <p className="nb-muted-sm">
                Keep your private document library synced across your phone and computer.
              </p>
              {authError && <div className="nb-inline-alert is-error">{authError}</div>}
              {authInfo && <div className="nb-inline-alert is-success">{authInfo}</div>}
              <label className="nb-field">
                <span>Email</span>
                <input
                  type="email"
                  required
                  value={authEmail}
                  onChange={(e) => setAuthEmail(e.target.value)}
                  placeholder="you@example.com"
                />
              </label>
              <label className="nb-field">
                <span>Password</span>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={authPassword}
                  onChange={(e) => setAuthPassword(e.target.value)}
                  placeholder="At least 6 characters"
                />
              </label>
            </div>

            <div className="nb-modal-footer">
              <button
                type="button"
                className="nb-btn nb-btn-soft"
                onClick={() => {
                  setAuthMode(authMode === 'signin' ? 'signup' : 'signin');
                  setAuthError(null);
                  setAuthInfo(null);
                }}
              >
                {authMode === 'signin'
                  ? 'Need an account? Sign up'
                  : 'Already have an account? Sign in'}
              </button>
              <button type="submit" className="nb-btn nb-btn-primary" disabled={authBusy}>
                {authBusy ? 'Please wait…' : authMode === 'signin' ? 'Sign in' : 'Create account'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Expanded Source-Page Preview Modal */}
      <SourcePreviewModal group={expandedPreview} onClose={() => setExpandedPreview(null)} />

      {/* Optional Check and Improve Modal */}
      <CheckImproveModal
        open={checkImproveOpen}
        sources={sources}
        initialTarget={checkImproveTarget}
        onClose={() => setCheckImproveOpen(false)}
        onUsageUpdate={(u) => setUsage(u)}
        onSaveAsStudyNote={async (title, content) => {
          if (!activeChat) return;
          const res = await addNoteSource(title, content, activeChat.id);
          setSources((prev) => [res.source, ...prev]);
          if (res.chat) {
            setChats((prev) => prev.map((c) => (c.id === res.chat!.id ? res.chat! : c)));
          }
        }}
      />
    </div>
  );
}
