export type SourceKind = 'pdf' | 'docx' | 'txt' | 'image' | 'note';

export type SourceStatus = 'reading' | 'ready' | 'partial' | 'error';

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TextSpan {
  text: string;
  rect: NormalizedRect;
  startOffset: number;
  endOffset: number;
}

export interface SourcePage {
  pageNumber: number;
  pageLabel: string;
  text: string;
  spans?: TextSpan[];
  hasExactPositions: boolean;
  isScannedOrEmpty?: boolean;
  legibilityNote?: string;
}

export interface Collection {
  id: string;
  name: string;
  createdAt: string;
}

export interface SourceDocument {
  id: string;
  name: string;
  kind: SourceKind;
  mimeType: string;
  sizeBytes: number;
  status: SourceStatus;
  statusMessage: string;
  warning?: string;
  createdAt: string;
  collectionId?: string | null;
  originalFileName?: string;
  storagePath?: string;
  pageCount: number;
  pages: SourcePage[];
}

export interface Citation {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceKind: SourceKind;
  pageNumber: number;
  pageLabel: string;
  quote: string;
  rects: NormalizedRect[];
  hasExactHighlight: boolean;
  highlightNote?: string;
}

export interface StudyNote {
  keyIdea: string;
  memoryTip: string;
  generatedAt: string;
  isDemo?: boolean;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
  insufficientEvidence?: boolean;
  uncertaintyNote?: string;
  citations?: Citation[];
  studyNote?: StudyNote;
  sourceIdsUsed?: string[];
  isDemo?: boolean;
}

export interface ChatSession {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  selectedSourceIds: string[];
  messages: ChatMessage[];
}

export interface UsageInfo {
  dateKey: string;
  questionCount: number;
  questionLimit: number;
  uploadCount: number;
  uploadLimit: number;
}

export interface AuthUser {
  id: string;
  email: string;
}

export interface UserWorkspace {
  sessionKey: string;
  user?: AuthUser | null;
  collections: Collection[];
  sources: SourceDocument[];
  chats: ChatSession[];
  activeChatId: string;
  usage: UsageInfo;
}
