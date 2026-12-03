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
  Pencil,
  Plus,
  Printer,
  RotateCcw,
  Search,
  Send,
  Settings,
  ShieldCheck,
  Sparkles,
  StickyNote,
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
  selectChat,
  signIn,
  signOut,
  signUp,
  updateChatSources,
  updateSource,
  uploadFileSource,
} from './api';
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
  Citation,
  Collection,
  HealthInfo,
  SourceSummary,
  UsageInfo,
} from './types';

interface PendingUpload {
  id: string;
  name: string;
}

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

  // Sidebar & navigation
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarTab, setSidebarTab] = useState<'library' | 'chats' | 'settings'>('library');
  const [librarySearch, setLibrarySearch] = useState('');
  const [activeCollectionFilter, setActiveCollectionFilter] = useState<string>('all');
  const [newFolderName, setNewFolderName] = useState('');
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

  // Upload & note modal
  const [pendingUploads, setPendingUploads] = useState<PendingUpload[]>([]);
  const [uploadBanner, setUploadBanner] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);
  const [plusMenuOpen, setPlusMenuOpen] = useState(false);
  const [noteModalOpen, setNoteModalOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteContent, setNoteContent] = useState('');
  const [savingNote, setSavingNote] = useState(false);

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

  // Voice dictation state
  const speechSupported = useMemo(() => Boolean(getSpeechRecognitionCtor()), []);
  const [dictationLang, setDictationLang] = useState(DICTATION_LANGUAGES[0].code);
  const [listening, setListening] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const baseTextBeforeVoiceRef = useRef('');

  const docInputRef = useRef<HTMLInputElement | null>(null);
  const imgInputRef = useRef<HTMLInputElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const plusWrapRef = useRef<HTMLDivElement | null>(null);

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

  async function handleFilesSelected(files: FileList | null) {
    if (!files || files.length === 0 || !activeChat) return;
    setPlusMenuOpen(false);
    setUploadBanner(null);

    const targetCol =
      activeCollectionFilter !== 'all' && activeCollectionFilter !== 'unfiled'
        ? activeCollectionFilter
        : null;

    for (const file of Array.from(files)) {
      const pendingId = `${Date.now()}-${Math.random()}`;
      setPendingUploads((prev) => [...prev, { id: pendingId, name: file.name }]);
      try {
        const res = await uploadFileSource(file, activeChat.id, targetCol);
        setSources((prev) => [res.source, ...prev]);
        if (res.chat) {
          setChats((prev) => prev.map((c) => (c.id === res.chat!.id ? res.chat! : c)));
        }
        setUploadBanner({
          type: 'success',
          text: `${res.source.name}: ${res.source.statusMessage}`,
        });
      } catch (err: unknown) {
        setUploadBanner({
          type: 'error',
          text: err instanceof Error ? err.message : `Could not read "${file.name}".`,
        });
      } finally {
        setPendingUploads((prev) => prev.filter((p) => p.id !== pendingId));
      }
    }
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
    if (!newFolderName.trim()) return;
    try {
      const res = await createCollection(newFolderName.trim());
      setCollections((prev) => [...prev, res.collection]);
      setNewFolderName('');
    } catch (err: unknown) {
      setUploadBanner({
        type: 'error',
        text: err instanceof Error ? err.message : 'Could not create folder.',
      });
    }
  }

  async function handleDeleteFolder(colId: string) {
    await deleteCollection(colId);
    setCollections((prev) => prev.filter((c) => c.id !== colId));
    setSources((prev) =>
      prev.map((s) => (s.collectionId === colId ? { ...s, collectionId: null } : s)),
    );
    if (activeCollectionFilter === colId) setActiveCollectionFilter('all');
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
    recognition.lang = dictationLang;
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

  function openCitationInModal(messageCitations: Citation[], clicked: Citation) {
    const key = `${clicked.sourceId}:${clicked.pageNumber}`;
    const samePage = messageCitations
      .map((c, idx) => ({ citation: c, index: idx + 1 }))
      .filter(
        (item) =>
          item.citation.sourceId === clicked.sourceId &&
          item.citation.pageNumber === clicked.pageNumber,
      );

    setExpandedPreview({
      key,
      sourceId: clicked.sourceId,
      sourceName: clicked.sourceName,
      sourceKind: clicked.sourceKind,
      pageNumber: clicked.pageNumber,
      pageLabel: clicked.pageLabel,
      citations: samePage,
    });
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
    setUploadBanner({
      type: 'success',
      text: 'All uploaded files, extracted text, and chats have been deleted.',
    });
  }

  return (
    <div className="nb-shell">
      {/* Compact Sidebar */}
      <aside
        className={`nb-sidebar ${sidebarOpen ? 'is-open' : 'is-closed'}`}
        aria-label="Library, chats, and settings"
      >
        <div className="nb-sidebar-top">
          <div className="nb-brand">
            <div className="nb-logo" aria-hidden="true">
              N
            </div>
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
              <div className="nb-search-box">
                <Search size={14} aria-hidden="true" />
                <input
                  type="search"
                  value={librarySearch}
                  onChange={(e) => setLibrarySearch(e.target.value)}
                  placeholder="Search library…"
                  aria-label="Search library documents"
                />
              </div>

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
                      onClick={() => handleDeleteFolder(col.id)}
                      aria-label={`Delete folder ${col.name}`}
                    >
                      <X size={11} />
                    </button>
                  </span>
                ))}
              </div>

              <form className="nb-new-folder" onSubmit={handleCreateFolder}>
                <input
                  type="text"
                  value={newFolderName}
                  onChange={(e) => setNewFolderName(e.target.value)}
                  placeholder="New folder (e.g. Biology)"
                  aria-label="New folder name"
                />
                <button
                  type="submit"
                  className="nb-icon-btn"
                  disabled={!newFolderName.trim()}
                  aria-label="Create folder"
                >
                  <FolderPlus size={15} />
                </button>
              </form>

              <div className="nb-lib-list">
                {filteredLibrarySources.length === 0 ? (
                  <div className="nb-lib-empty">
                    <p>No documents here yet.</p>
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
                            <option value="">No folder</option>
                            {collections.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name}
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
                <span>New chat</span>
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
              <div className="nb-settings-card">
                <h3>
                  <User size={15} /> Account
                </h3>
                {user ? (
                  <>
                    <p className="nb-muted-sm">Signed in as {user.email}</p>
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
                    Cloud sign-in (Supabase) is not configured yet. Files are stored in your local
                    browser session on this server.
                  </p>
                )}
              </div>

              {usage && (
                <div className="nb-settings-card">
                  <h3>Daily Usage</h3>
                  <p className="nb-muted-sm">
                    Questions today: <strong>{usage.questionCount}</strong> / {usage.questionLimit}
                  </p>
                  <p className="nb-muted-sm">
                    Uploads today: <strong>{usage.uploadCount}</strong> / {usage.uploadLimit}
                  </p>
                </div>
              )}

              <div className="nb-settings-card">
                <h3>
                  <ShieldCheck size={15} /> Privacy &amp; AI Terms
                </h3>
                <p className="nb-muted-sm">
                  Your files are stored privately and never modified. Only relevant passages are
                  sent to the configured AI service ({health?.modelName || 'Gemini'}) on the server.
                </p>
                <p className="nb-muted-sm">
                  If using a Free Tier Gemini API key, Google’s API terms allow Google to use prompts
                  for product improvement unless you are on a paid/zero-data-retention billing plan.
                </p>
                <button
                  type="button"
                  className="nb-btn nb-btn-soft nb-full-btn"
                  onClick={handleLoadDemo}
                  style={{ marginBottom: 8 }}
                >
                  <Sparkles size={14} />
                  <span>Load Demo Library</span>
                </button>
                <button
                  type="button"
                  className="nb-btn nb-btn-danger nb-full-btn"
                  onClick={handleDeleteAllData}
                >
                  <Trash2 size={14} />
                  <span>Delete all my files &amp; chats</span>
                </button>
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
              <span className="nb-hide-xs">New chat</span>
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

        {/* Upload progress & status */}
        {(pendingUploads.length > 0 || uploadBanner) && (
          <div className="nb-status-strip">
            {pendingUploads.map((p) => (
              <div key={p.id} className="nb-source-pill is-reading">
                <Loader2 size={14} className="nb-spin" />
                <span>Reading {p.name}…</span>
              </div>
            ))}
            {uploadBanner && (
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
            )}
          </div>
        )}

        {/* Chat & Visual Answer Canvas */}
        <main className="nb-chat-area" aria-live="polite">
          {initialLoading ? (
            <div className="nb-empty-state">
              <Loader2 size={28} className="nb-spin" />
              <p>Opening Notbot…</p>
            </div>
          ) : !activeChat || activeChat.messages.length === 0 ? (
            <div className="nb-empty-state">
              <div className="nb-empty-card">
                <h2>Study with your own sources</h2>
                <p>
                  Upload PDFs, Word docs, images of handwritten notes, or paste text. Notbot answers
                  only from your selected sources and shows the exact highlighted page.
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
                        className={`nb-visual-answer ${
                          hasCitations ? 'has-preview' : ''
                        }`}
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
                                      openCitationInModal(msg.citations!, cit);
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

            <div className="nb-plus-anchor" ref={plusWrapRef}>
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
                  ? 'Ask a question about your selected sources…'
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
                {authMode === 'signin' ? 'Need an account? Sign up' : 'Already have an account? Sign in'}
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
    </div>
  );
}
