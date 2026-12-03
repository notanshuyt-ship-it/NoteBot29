import path from 'node:path';
import { config } from './config.js';
import type { SourceKind } from './types.js';

export interface ValidationResult {
  valid: boolean;
  kind?: SourceKind;
  detectedMime?: string;
  error?: string;
}

const PDF_MAGIC = Buffer.from('%PDF-', 'ascii');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const ZIP_MAGIC = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
const WORD_DOC_MARKER = Buffer.from('word/document.xml', 'ascii');

export function sanitizeFileName(name: string): string {
  const base = path.basename(name || 'document');
  const cleaned = base.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned || 'document';
}

function isLikelyPlainText(buffer: Buffer): boolean {
  if (buffer.length === 0) return false;
  // Reject files with null bytes or known binary headers
  if (buffer.includes(0x00)) return false;
  if (buffer.subarray(0, 5).equals(PDF_MAGIC)) return false;
  if (buffer.subarray(0, 8).equals(PNG_MAGIC)) return false;
  if (buffer.subarray(0, 3).equals(JPG_MAGIC)) return false;
  if (buffer.subarray(0, 4).equals(ZIP_MAGIC)) return false;
  // Reject PE executables ("MZ") and ELF binaries
  if (buffer[0] === 0x4d && buffer[1] === 0x5a) return false;
  if (
    buffer.length >= 4 &&
    buffer[0] === 0x7f &&
    buffer[1] === 0x45 &&
    buffer[2] === 0x4c &&
    buffer[3] === 0x46
  ) {
    return false;
  }

  const sample = buffer.subarray(0, Math.min(buffer.length, 8192));
  let controlCount = 0;
  for (const byte of sample) {
    // Allow tab (9), LF (10), CR (13), and printable/UTF-8 bytes (>= 32)
    if (byte < 32 && byte !== 9 && byte !== 10 && byte !== 13) {
      controlCount++;
    }
  }
  if (controlCount / sample.length > 0.02) {
    return false;
  }

  // Validate UTF-8 decoding with fatal=true
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    decoder.decode(sample);
    return true;
  } catch {
    return false;
  }
}

export function validateUploadedFile(
  buffer: Buffer,
  originalName: string,
): ValidationResult {
  if (!buffer || buffer.length === 0) {
    return {
      valid: false,
      error: `"${sanitizeFileName(originalName)}" is empty. Please choose a file with content.`,
    };
  }

  if (buffer.length > config.maxFileSizeBytes) {
    return {
      valid: false,
      error: `"${sanitizeFileName(originalName)}" is too large (limit is ${config.maxFileSizeMb} MB).`,
    };
  }

  // Check magic bytes first — never trust file extension alone
  if (buffer.subarray(0, 5).equals(PDF_MAGIC)) {
    return { valid: true, kind: 'pdf', detectedMime: 'application/pdf' };
  }

  if (buffer.subarray(0, 8).equals(PNG_MAGIC)) {
    return { valid: true, kind: 'image', detectedMime: 'image/png' };
  }

  if (buffer.subarray(0, 3).equals(JPG_MAGIC)) {
    return { valid: true, kind: 'image', detectedMime: 'image/jpeg' };
  }

  if (buffer.subarray(0, 4).equals(ZIP_MAGIC)) {
    if (buffer.includes(WORD_DOC_MARKER)) {
      return {
        valid: true,
        kind: 'docx',
        detectedMime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      };
    }
    return {
      valid: false,
      error: `"${sanitizeFileName(originalName)}" looks like a ZIP archive, not a Word (.docx) document.`,
    };
  }

  const ext = path.extname(originalName).toLowerCase();
  if (ext === '.txt' || ext === '.md' || ext === '.markdown' || ext === '.csv') {
    if (isLikelyPlainText(buffer)) {
      return { valid: true, kind: 'txt', detectedMime: 'text/plain' };
    }
    return {
      valid: false,
      error: `"${sanitizeFileName(originalName)}" does not contain readable UTF-8 text.`,
    };
  }

  if (['.pdf', '.png', '.jpg', '.jpeg', '.docx'].includes(ext)) {
    return {
      valid: false,
      error: `"${sanitizeFileName(originalName)}" appears damaged or its contents do not match a ${ext.toUpperCase()} file.`,
    };
  }

  return {
    valid: false,
    error: `Unsupported file type for "${sanitizeFileName(originalName)}". Supported types: PDF, DOCX, TXT, PNG, and JPG.`,
  };
}
