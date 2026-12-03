export type SourceKind = 'pdf' | 'docx' | 'txt' | 'image' | 'note';
export type SourceStatus = 'reading' | 'ready' | 'partial' | 'error';

export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface SourcePageSummary {
  pageNumber: number;
  pageLabel: string;
  hasExactPositions: boolean;
  legibilityNote?: string;
  previewSnippet: string;
}

export interface Collection {
  id: string;
  name: string;
  createdAt: string;
}

export interface SourceSummary {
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
  pageCount: number;
  pages: SourcePageSummary[];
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

export interface HealthInfo {
  ok: boolean;
  provider: string;
  modelName: string;
  modelConfigured: boolean;
  visionConfigured: boolean;
  supabaseConfigured: boolean;
  isVercel: boolean;
  maxFileSizeMb: number;
  dailyQuestionLimit: number;
  dailyUploadLimit: number;
}

export interface WorkspaceResponse {
  mode: 'supabase' | 'local';
  sessionKey: string;
  user: AuthUser | null;
  collections: Collection[];
  sources: SourceSummary[];
  chats: ChatSession[];
  activeChatId: string;
  usage: UsageInfo;
}

export interface PageDetailResponse {
  sourceId: string;
  sourceName: string;
  sourceKind: SourceKind;
  pageNumber: number;
  pageLabel: string;
  text: string;
  hasExactPositions: boolean;
  legibilityNote?: string;
}

export type CheckImproveAction = 'simplify' | 'improve' | 'fact_check';

export type FactCheckVerdict =
  | 'supported'
  | 'possibly_incorrect'
  | 'outdated'
  | 'unable_to_verify';

export interface WebSourceLink {
  title: string;
  url: string;
}

export interface CheckImproveResult {
  action: CheckImproveAction;
  originalPassage: string;
  sourceName: string;
  pageLabel: string;
  suggestedText?: string;
  verdict?: FactCheckVerdict;
  explanation?: string;
  correctedVersion?: string;
  webSources?: WebSourceLink[];
  checkedAt: string;
  isDemo?: boolean;
}
