import dotenv from 'dotenv';
import path from 'node:path';

dotenv.config();

export type ModelProvider = 'gemini' | 'openai-compatible';

export interface AppConfig {
  port: number;
  isVercel: boolean;
  modelProvider: ModelProvider;
  geminiApiKey: string;
  geminiModel: string;
  openaiApiKey: string;
  openaiBaseUrl: string;
  openaiModel: string;
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  maxFileSizeBytes: number;
  maxFileSizeMb: number;
  dailyQuestionLimit: number;
  dailyUploadLimit: number;
  dataDir: string;
}

const isVercel = process.env.VERCEL === '1';
const hasSupabase = Boolean(
  process.env.SUPABASE_URL?.trim() &&
    process.env.SUPABASE_ANON_KEY?.trim() &&
    process.env.SUPABASE_SERVICE_ROLE_KEY?.trim(),
);
const defaultMaxMb = isVercel && !hasSupabase ? 4 : 20;
const maxMb = Number(process.env.MAX_FILE_SIZE_MB || String(defaultMaxMb));
const safeMaxMb = Number.isFinite(maxMb) && maxMb > 0 ? maxMb : defaultMaxMb;

const qLimit = Number(process.env.DAILY_QUESTION_LIMIT || '50');
const uLimit = Number(process.env.DAILY_UPLOAD_LIMIT || '25');

export const config: AppConfig = {
  port: Number(process.env.PORT || '3001'),
  isVercel,
  modelProvider:
    process.env.MODEL_PROVIDER === 'openai-compatible' ? 'openai-compatible' : 'gemini',
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() || '',
  geminiModel: process.env.GEMINI_MODEL?.trim() || 'gemini-4-hydrogen',
  openaiApiKey: process.env.OPENAI_API_KEY?.trim() || '',
  openaiBaseUrl: (process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(
    /\/+$/,
    '',
  ),
  openaiModel: process.env.OPENAI_MODEL?.trim() || 'gpt-4o-mini',
  supabaseUrl: process.env.SUPABASE_URL?.trim() || '',
  supabaseAnonKey: process.env.SUPABASE_ANON_KEY?.trim() || '',
  supabaseServiceRoleKey: process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() || '',
  maxFileSizeMb: safeMaxMb,
  maxFileSizeBytes: safeMaxMb * 1024 * 1024,
  dailyQuestionLimit: Number.isFinite(qLimit) && qLimit > 0 ? qLimit : 50,
  dailyUploadLimit: Number.isFinite(uLimit) && uLimit > 0 ? uLimit : 25,
  dataDir: isVercel ? path.resolve('/tmp', 'notbot-data') : path.resolve(process.cwd(), 'data'),
};

export function isModelConfigured(): boolean {
  if (config.modelProvider === 'gemini') {
    return Boolean(config.geminiApiKey);
  }
  return Boolean(config.openaiApiKey);
}

export function isVisionConfigured(): boolean {
  return Boolean(
    config.geminiApiKey || (config.modelProvider === 'openai-compatible' && config.openaiApiKey),
  );
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    config.supabaseUrl && config.supabaseAnonKey && config.supabaseServiceRoleKey,
  );
}
