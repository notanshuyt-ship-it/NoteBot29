import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import mammoth from 'mammoth';
import { GoogleGenAI } from '@google/genai';
import { config, isVisionConfigured } from './config.js';
import type { SourceDocument, SourceKind, SourcePage, TextSpan } from './types.js';

const require = createRequire(import.meta.url);

/**
 * Polyfills browser DOM globals (DOMMatrix, Path2D, ImageData) that pdfjs-dist v5
 * may reference in Node/Vercel Serverless runtimes where @napi-rs/canvas is absent.
 */
function ensurePdfDomGlobals(): void {
  const g = globalThis as Record<string, unknown>;

  if (typeof g.DOMMatrix === 'undefined') {
    class DOMMatrixPolyfill {
      a = 1;
      b = 0;
      c = 0;
      d = 1;
      e = 0;
      f = 0;
      is2D = true;

      constructor(init?: number[] | string) {
        if (Array.isArray(init) && init.length >= 6) {
          [this.a, this.b, this.c, this.d, this.e, this.f] = init;
        }
      }

      get m11() { return this.a; }
      get m12() { return this.b; }
      get m21() { return this.c; }
      get m22() { return this.d; }
      get m41() { return this.e; }
      get m42() { return this.f; }

      multiply(other: DOMMatrixPolyfill): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill([
          this.a * other.a + this.c * other.b,
          this.b * other.a + this.d * other.b,
          this.a * other.c + this.c * other.d,
          this.b * other.c + this.d * other.d,
          this.a * other.e + this.c * other.f + this.e,
          this.b * other.e + this.d * other.f + this.f,
        ]);
      }

      multiplySelf(other: DOMMatrixPolyfill): this {
        const res = this.multiply(other);
        this.a = res.a; this.b = res.b; this.c = res.c;
        this.d = res.d; this.e = res.e; this.f = res.f;
        return this;
      }

      preMultiplySelf(other: DOMMatrixPolyfill): this {
        const res = other.multiply(this);
        this.a = res.a; this.b = res.b; this.c = res.c;
        this.d = res.d; this.e = res.e; this.f = res.f;
        return this;
      }

      translate(tx = 0, ty = 0): DOMMatrixPolyfill {
        return this.multiply(new DOMMatrixPolyfill([1, 0, 0, 1, tx, ty]));
      }

      scale(sx = 1, sy = sx): DOMMatrixPolyfill {
        return this.multiply(new DOMMatrixPolyfill([sx, 0, 0, sy, 0, 0]));
      }

      invertSelf(): this {
        const det = this.a * this.d - this.b * this.c;
        if (!det) return this;
        const a = this.d / det;
        const b = -this.b / det;
        const c = -this.c / det;
        const d = this.a / det;
        const e = (this.c * this.f - this.d * this.e) / det;
        const f = (this.b * this.e - this.a * this.f) / det;
        this.a = a; this.b = b; this.c = c;
        this.d = d; this.e = e; this.f = f;
        return this;
      }

      inverse(): DOMMatrixPolyfill {
        return new DOMMatrixPolyfill([this.a, this.b, this.c, this.d, this.e, this.f]).invertSelf();
      }

      transformPoint(pt: { x?: number; y?: number } = {}) {
        const x = pt.x ?? 0;
        const y = pt.y ?? 0;
        return {
          x: this.a * x + this.c * y + this.e,
          y: this.b * x + this.d * y + this.f,
          z: 0,
          w: 1,
        };
      }

      static fromMatrix(m?: Partial<DOMMatrixPolyfill>) {
        return new DOMMatrixPolyfill([
          m?.a ?? 1, m?.b ?? 0, m?.c ?? 0,
          m?.d ?? 1, m?.e ?? 0, m?.f ?? 0,
        ]);
      }

      static fromFloat32Array(arr: Float32Array) {
        return new DOMMatrixPolyfill(Array.from(arr));
      }

      static fromFloat64Array(arr: Float64Array) {
        return new DOMMatrixPolyfill(Array.from(arr));
      }
    }
    g.DOMMatrix = DOMMatrixPolyfill;
  }

  if (typeof g.Path2D === 'undefined') {
    g.Path2D = class Path2DPolyfill {
      moveTo() {}
      lineTo() {}
      bezierCurveTo() {}
      quadraticCurveTo() {}
      closePath() {}
      rect() {}
      arc() {}
      addPath() {}
    };
  }

  if (typeof g.ImageData === 'undefined') {
    g.ImageData = class ImageDataPolyfill {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(width: number, height: number) {
        this.width = width;
        this.height = height;
        this.data = new Uint8ClampedArray(width * height * 4);
      }
    };
  }
}

export interface ExtractionResult {
  status: SourceDocument['status'];
  statusMessage: string;
  warning?: string;
  pages: SourcePage[];
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function normalizePageText(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * Detects if extracted PDF text is empty or clearly garbled (e.g. broken font encoding).
 * Never rejects short pages, tables, or non-English scripts (Hindi, Arabic, CJK, etc.).
 */
export function isUsableExtractedText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;

  let replacementCount = 0;
  let controlCount = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const code = trimmed.charCodeAt(i);
    if (code === 0xfffd) replacementCount++;
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) controlCount++;
  }

  if (replacementCount / trimmed.length > 0.2) return false;
  if (controlCount / trimmed.length > 0.1) return false;
  return true;
}

function parseJsonSafe<T>(raw: string): T | null {
  const trimmed = raw.trim();
  try {
    return JSON.parse(trimmed) as T;
  } catch {
    const match = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (match?.[1]) {
      try {
        return JSON.parse(match[1].trim()) as T;
      } catch {
        return null;
      }
    }
    const first = trimmed.indexOf('{');
    const last = trimmed.lastIndexOf('}');
    if (first >= 0 && last > first) {
      try {
        return JSON.parse(trimmed.slice(first, last + 1)) as T;
      } catch {
        return null;
      }
    }
    return null;
  }
}

function splitIntoSections(
  text: string,
  labelPrefix: 'Section' | 'Lines',
): SourcePage[] {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return [];

  if (labelPrefix === 'Lines') {
    const lines = normalized.split('\n');
    const linesPerPage = 45;
    const pages: SourcePage[] = [];
    for (let i = 0; i < lines.length; i += linesPerPage) {
      const slice = lines.slice(i, i + linesPerPage);
      const startLine = i + 1;
      const endLine = i + slice.length;
      pages.push({
        pageNumber: pages.length + 1,
        pageLabel: `Lines ${startLine}–${endLine}`,
        text: slice.join('\n'),
        hasExactPositions: false,
      });
    }
    return pages;
  }

  const paragraphs = normalized.split(/\n{2,}/);
  const pages: SourcePage[] = [];
  let current = '';

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) continue;
    if (current && current.length + trimmed.length + 2 > 1600) {
      pages.push({
        pageNumber: pages.length + 1,
        pageLabel: `Section ${pages.length + 1}`,
        text: current,
        hasExactPositions: false,
      });
      current = trimmed;
    } else {
      current = current ? `${current}\n\n${trimmed}` : trimmed;
    }
  }
  if (current) {
    pages.push({
      pageNumber: pages.length + 1,
      pageLabel: `Section ${pages.length + 1}`,
      text: current,
      hasExactPositions: false,
    });
  }
  return pages;
}

interface PdfOcrResult {
  pages: Map<number, { text: string; note?: string; uncertain?: boolean }>;
  errorMessage?: string;
}

async function ocrScannedPdfWithGemini(
  buffer: Buffer,
  scannedPageNumbers: number[],
): Promise<PdfOcrResult> {
  const results = new Map<number, { text: string; note?: string; uncertain?: boolean }>();
  if (!config.geminiApiKey || scannedPageNumbers.length === 0) {
    return { pages: results };
  }

  const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
  const modelsToTry =
    config.geminiModel === 'gemini-4-hydrogen'
      ? [config.geminiModel, 'gemini-3.5-flash-lite']
      : [config.geminiModel];

  // Process in small batches (up to 5 pages per call) to fit Vercel timeouts and token limits
  const batchSize = 5;
  let lastErrorMsg: string | undefined;

  for (let i = 0; i < scannedPageNumbers.length; i += batchSize) {
    const batch = scannedPageNumbers.slice(i, i + batchSize);
    const prompt = `Transcribe ONLY the visible printed text and handwriting from these 1-based page numbers of the attached PDF: ${batch.join(', ')}.
Rules:
- Preserve headings, lists, tables, and line order where practical.
- Never summarize or invent unreadable words. If a word is unclear, write [unclear] and explain in note.
- If a page is blank or illegible, return empty text and explain in note.
Return strict JSON only:
{"pages":[{"pageNumber":1,"text":"...","unclear":false,"note":"optional legibility note"}]}`;

    let batchSucceeded = false;
    for (const model of modelsToTry) {
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    inlineData: {
                      mimeType: 'application/pdf',
                      data: buffer.toString('base64'),
                    },
                  },
                  { text: prompt },
                ],
              },
            ],
            config: {
              responseMimeType: 'application/json',
            },
          });

          const raw = response.text?.trim();
          if (!raw) {
            lastErrorMsg = 'OCR service returned an empty response.';
            continue;
          }
          const parsed = parseJsonSafe<{
            pages?: Array<{
              pageNumber: number;
              text?: string;
              unclear?: boolean;
              note?: string;
            }>;
          }>(raw);

          if (parsed?.pages) {
            for (const p of parsed.pages) {
              if (typeof p.pageNumber === 'number') {
                results.set(p.pageNumber, {
                  text: (p.text || '').trim(),
                  uncertain: Boolean(p.unclear),
                  note: p.note?.trim() || undefined,
                });
              }
            }
            batchSucceeded = true;
            break;
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          lastErrorMsg = msg;
          if (/503|high demand|overloaded|unavailable|fetch failed|ETIMEDOUT/i.test(msg) && attempt === 0) {
            await new Promise((r) => setTimeout(r, 800));
            continue;
          }
          if (/503|429|rate limit|quota|high demand|overloaded/i.test(msg)) {
            break; // try fallback model
          }
          break;
        }
      }
      if (batchSucceeded) break;
    }
  }

  return {
    pages: results,
    errorMessage: results.size === 0 ? lastErrorMsg : undefined,
  };
}

async function extractPdf(buffer: Buffer): Promise<ExtractionResult> {
  ensurePdfDomGlobals();
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  try {
    const workerPath = require.resolve('pdfjs-dist/legacy/build/pdf.worker.mjs');
    pdfjsLib.GlobalWorkerOptions.workerSrc = pathToFileURL(workerPath).href;
  } catch {
    // Fallback to pdfjs default worker resolution
  }

  let doc: Awaited<ReturnType<typeof pdfjsLib.getDocument>['promise']>;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      verbosity: 0,
    });
    doc = await loadingTask.promise;
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : '';
    if (name === 'PasswordException' || /password|encrypted/i.test(message)) {
      return {
        status: 'error',
        statusMessage:
          'This PDF is password-protected. Please remove the password and upload it again.',
        pages: [],
      };
    }
    return {
      status: 'error',
      statusMessage: `This PDF could not be read (${message.slice(0, 120)}). It may be damaged or incomplete.`,
      pages: [],
    };
  }

  const pages: SourcePage[] = [];
  const pagesNeedingOcr: number[] = [];

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    let pageText = '';
    const spans: TextSpan[] = [];
    let lastY: number | null = null;

    try {
      const page = await doc.getPage(pageNum);
      const viewport = page.getViewport({ scale: 1.0 });
      const textContent = await page.getTextContent();

      for (const rawItem of textContent.items) {
        if (!('str' in rawItem)) continue;
        const item = rawItem;
        const str = item.str;
        if (!str) continue;

        const tx = pdfjsLib.Util.transform(viewport.transform, item.transform);
        const vx = tx[4];
        const vy = tx[5];
        const fontHeight = Math.max(Math.hypot(tx[0], tx[1]), item.height || 10);

        if (lastY !== null && Math.abs(vy - lastY) > fontHeight * 0.6) {
          pageText += '\n';
        } else if (pageText.length > 0 && !pageText.endsWith(' ') && !pageText.endsWith('\n')) {
          pageText += ' ';
        }

        const startOffset = pageText.length;
        pageText += str;
        const endOffset = pageText.length;

        const itemWidth = Math.max(item.width || 0, 1);
        const top = vy - fontHeight * 0.85;
        const rect = {
          x: clamp01(vx / viewport.width),
          y: clamp01(top / viewport.height),
          width: clamp01(itemWidth / viewport.width),
          height: clamp01((fontHeight * 1.2) / viewport.height),
        };

        spans.push({ text: str, rect, startOffset, endOffset });
        lastY = vy;
      }
    } catch {
      // If text extraction fails on this specific page, mark it for OCR fallback
      pageText = '';
    }

    const normalized = normalizePageText(pageText);
    const usable = isUsableExtractedText(normalized);
    if (!usable) {
      pagesNeedingOcr.push(pageNum);
    }

    pages.push({
      pageNumber: pageNum,
      pageLabel: `Page ${pageNum}`,
      text: usable ? normalized : '',
      spans: usable && spans.length > 0 ? spans : undefined,
      hasExactPositions: usable && spans.length > 0,
      isScannedOrEmpty: !usable,
    });
  }

  let ocrErrorMessage: string | undefined;
  if (pagesNeedingOcr.length > 0 && config.geminiApiKey) {
    const ocrResult = await ocrScannedPdfWithGemini(buffer, pagesNeedingOcr);
    ocrErrorMessage = ocrResult.errorMessage;
    for (const p of pages) {
      const ocr = ocrResult.pages.get(p.pageNumber);
      if (ocr && ocr.text) {
        p.text = ocr.text;
        p.hasExactPositions = false;
        p.isScannedOrEmpty = false;
        p.legibilityNote =
          ocr.note ||
          (ocr.uncertain
            ? 'Some words on this scanned/handwritten page were marked uncertain by OCR.'
            : 'Text read via OCR from scanned page; exact inline highlights are unavailable.');
      }
    }
  }

  const unreadablePages = pages.filter((p) => !p.text).map((p) => p.pageNumber);
  if (unreadablePages.length === pages.length) {
    let msg: string;
    if (!config.geminiApiKey) {
      msg =
        'Text extraction found no selectable text in this PDF, and OCR needs GEMINI_API_KEY configured on the server.';
    } else if (ocrErrorMessage) {
      msg = `Text extraction found no selectable text, and OCR failed (${ocrErrorMessage.slice(0, 140)}). You can retry later.`;
    } else {
      msg =
        'No readable text was found on any page of this PDF (pages may be blank or illegible scans).';
    }
    return {
      status: 'error',
      statusMessage: msg,
      pages,
    };
  }

  if (unreadablePages.length > 0) {
    const readableCount = pages.length - unreadablePages.length;
    return {
      status: 'partial',
      statusMessage: `Needs attention · Read ${readableCount} of ${pages.length} pages`,
      warning: `Page(s) ${unreadablePages.join(', ')} had no readable text${
        ocrErrorMessage ? ` (OCR error: ${ocrErrorMessage.slice(0, 100)})` : ''
      }.`,
      pages,
    };
  }

  const ocrPages = pages.filter((p) => !p.hasExactPositions && p.text).map((p) => p.pageNumber);
  if (ocrPages.length > 0) {
    const textPagesCount = pages.length - ocrPages.length;
    const summary =
      textPagesCount > 0
        ? `Ready · ${textPagesCount} text page(s), ${ocrPages.length} OCR page(s)`
        : `Ready · ${pages.length} page${pages.length === 1 ? '' : 's'} (via OCR)`;
    return {
      status: 'ready',
      statusMessage: summary,
      warning: `Page(s) ${ocrPages.join(', ')} were read via OCR; previews show the full page and quoted passage.`,
      pages,
    };
  }

  return {
    status: 'ready',
    statusMessage: `Ready · ${pages.length} page${pages.length === 1 ? '' : 's'}`,
    pages,
  };
}

async function extractDocx(buffer: Buffer): Promise<ExtractionResult> {
  try {
    const result = await mammoth.extractRawText({ buffer });
    const pages = splitIntoSections(result.value || '', 'Section');
    if (pages.length === 0) {
      return {
        status: 'error',
        statusMessage: 'This Word document appears to be empty.',
        pages: [],
      };
    }
    return {
      status: 'ready',
      statusMessage: `Ready · ${pages.length} section${pages.length === 1 ? '' : 's'}`,
      pages,
    };
  } catch {
    return {
      status: 'error',
      statusMessage: 'This Word (.docx) document could not be read. It may be damaged.',
      pages: [],
    };
  }
}

function extractTxt(buffer: Buffer): ExtractionResult {
  const raw = buffer.toString('utf-8').replace(/^\uFEFF/, '');
  const pages = splitIntoSections(raw, 'Lines');
  if (pages.length === 0) {
    return {
      status: 'error',
      statusMessage: 'This text file is empty.',
      pages: [],
    };
  }
  return {
    status: 'ready',
    statusMessage: `Ready · ${pages.length} section${pages.length === 1 ? '' : 's'}`,
    pages,
  };
}

interface ImageOcrPayload {
  text?: string;
  hasHandwriting?: boolean;
  legibility?: 'clear' | 'uncertain' | 'unreadable';
  legibilityNote?: string;
  blocks?: Array<{
    text: string;
    box: [number, number, number, number];
  }>;
}

async function extractImage(buffer: Buffer, mimeType: string): Promise<ExtractionResult> {
  if (!isVisionConfigured()) {
    return {
      status: 'error',
      statusMessage:
        'Image reading needs an AI Vision API key (GEMINI_API_KEY or OPENAI_API_KEY) configured on the server.',
      pages: [],
    };
  }

  const prompt = `Read all visible printed text and handwriting in this image.
Rules:
- Never guess or invent unreadable words. If something is blurry or unclear, mark legibility as "uncertain", mark unclear words as [unclear], and explain in legibilityNote.
- If there is no readable text at all, set legibility to "unreadable" and text to "".
- For each readable text block, include its bounding box [ymin, xmin, ymax, xmax] scaled 0 to 1000.
Return strict JSON only:
{
  "text": "full transcribed text",
  "hasHandwriting": true/false,
  "legibility": "clear" | "uncertain" | "unreadable",
  "legibilityNote": "plain English note if blurry, handwritten, or partially unreadable",
  "blocks": [{"text": "...", "box": [ymin, xmin, ymax, xmax]}]
}`;

  let parsed: ImageOcrPayload | null = null;

  try {
    if (config.geminiApiKey) {
      const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
      const models =
        config.geminiModel === 'gemini-4-hydrogen'
          ? [config.geminiModel, 'gemini-3.5-flash-lite']
          : [config.geminiModel];

      for (const model of models) {
        try {
          const response = await ai.models.generateContent({
            model,
            contents: [
              {
                role: 'user',
                parts: [
                  {
                    inlineData: {
                      mimeType,
                      data: buffer.toString('base64'),
                    },
                  },
                  { text: prompt },
                ],
              },
            ],
            config: {
              responseMimeType: 'application/json',
            },
          });
          if (response.text) {
            parsed = parseJsonSafe<ImageOcrPayload>(response.text);
            if (parsed) break;
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!/503|429|rate limit|high demand|overloaded/i.test(msg)) throw err;
        }
      }
    } else if (config.openaiApiKey) {
      const dataUrl = `data:${mimeType};base64,${buffer.toString('base64')}`;
      const res = await fetch(`${config.openaiBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${config.openaiApiKey}`,
        },
        body: JSON.stringify({
          model: config.openaiModel,
          response_format: { type: 'json_object' },
          messages: [
            {
              role: 'user',
              content: [
                { type: 'text', text: prompt },
                { type: 'image_url', image_url: { url: dataUrl } },
              ],
            },
          ],
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        const content = json.choices?.[0]?.message?.content;
        if (content) parsed = parseJsonSafe<ImageOcrPayload>(content);
      }
    }
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : 'Unknown OCR error';
    return {
      status: 'error',
      statusMessage: `Could not read this image right now (${msg.slice(0, 120)}). Please retry.`,
      pages: [],
    };
  }

  const fullText = (parsed?.text || '').trim();
  if (!parsed || parsed.legibility === 'unreadable' || !fullText) {
    return {
      status: 'error',
      statusMessage:
        parsed?.legibilityNote || 'No readable text was found in this image.',
      pages: [],
    };
  }

  const spans: TextSpan[] = [];
  let cursor = 0;
  for (const block of parsed.blocks || []) {
    if (!block.text || !Array.isArray(block.box) || block.box.length !== 4) continue;
    const [ymin, xmin, ymax, xmax] = block.box.map((n) => clamp01(Number(n) / 1000));
    const idx = fullText.indexOf(block.text, cursor);
    const startOffset = idx >= 0 ? idx : cursor;
    const endOffset = startOffset + block.text.length;
    if (idx >= 0) cursor = endOffset;

    spans.push({
      text: block.text,
      rect: {
        x: xmin,
        y: ymin,
        width: Math.max(0.01, xmax - xmin),
        height: Math.max(0.01, ymax - ymin),
      },
      startOffset,
      endOffset,
    });
  }

  const uncertain = parsed.legibility === 'uncertain' || Boolean(parsed.hasHandwriting);
  const warning = uncertain
    ? parsed.legibilityNote ||
      'This image includes handwriting or unclear areas. Please inspect the original image to be sure.'
    : undefined;

  return {
    status: parsed.legibility === 'uncertain' ? 'partial' : 'ready',
    statusMessage: uncertain ? 'Needs attention · Check handwriting' : 'Ready · Image text read',
    warning,
    pages: [
      {
        pageNumber: 1,
        pageLabel: 'Image',
        text: fullText,
        spans: spans.length > 0 ? spans : undefined,
        hasExactPositions: spans.length > 0,
        legibilityNote: warning,
      },
    ],
  };
}

export async function extractSourceContent(
  buffer: Buffer,
  kind: SourceKind,
  mimeType: string,
): Promise<ExtractionResult> {
  switch (kind) {
    case 'pdf':
      return extractPdf(buffer);
    case 'docx':
      return extractDocx(buffer);
    case 'txt':
      return extractTxt(buffer);
    case 'image':
      return extractImage(buffer, mimeType);
    default:
      return {
        status: 'error',
        statusMessage: 'Unsupported source type.',
        pages: [],
      };
  }
}

export function extractNoteContent(text: string): ExtractionResult {
  const pages = splitIntoSections(text, 'Lines');
  if (pages.length === 0) {
    return {
      status: 'error',
      statusMessage: 'Please enter some note text before saving.',
      pages: [],
    };
  }
  return {
    status: 'ready',
    statusMessage: `Ready · ${pages.length} section${pages.length === 1 ? '' : 's'}`,
    pages,
  };
}
