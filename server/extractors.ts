import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist/legacy/build/pdf.mjs';
import { GoogleGenAI } from '@google/genai';
import { config, isVisionConfigured } from './config.js';
import type { SourceDocument, SourceKind, SourcePage, TextSpan } from './types.js';

export interface ExtractionResult {
  status: SourceDocument['status'];
  statusMessage: string;
  warning?: string;
  pages: SourcePage[];
}

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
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

  // DOCX: split on paragraph boundaries around ~1600 chars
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

async function ocrScannedPdfWithGemini(
  buffer: Buffer,
  scannedPageNumbers: number[],
): Promise<Map<number, { text: string; note?: string }>> {
  const results = new Map<number, { text: string; note?: string }>();
  if (!config.geminiApiKey || scannedPageNumbers.length === 0) return results;

  try {
    const ai = new GoogleGenAI({ apiKey: config.geminiApiKey });
    const response = await ai.models.generateContent({
      model: config.geminiModel,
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
            {
              text: `Transcribe ONLY the visible text from these 1-based page numbers of the attached PDF: ${scannedPageNumbers.join(', ')}.
Never invent or guess unreadable text. If a page is blank or illegible, return empty text and explain in note.
Return strict JSON only: {"pages":[{"pageNumber":1,"text":"...","note":"optional legibility note"}]}`,
            },
          ],
        },
      ],
      config: {
        responseMimeType: 'application/json',
      },
    });

    const raw = response.text?.trim();
    if (!raw) return results;
    const parsed = JSON.parse(raw) as {
      pages?: Array<{ pageNumber: number; text?: string; note?: string }>;
    };
    for (const p of parsed.pages || []) {
      if (typeof p.pageNumber === 'number') {
        results.set(p.pageNumber, {
          text: (p.text || '').trim(),
          note: p.note?.trim() || undefined,
        });
      }
    }
  } catch {
    // Graceful fallback: caller handles unread scanned pages honestly
  }
  return results;
}

async function extractPdf(buffer: Buffer): Promise<ExtractionResult> {
  let doc: pdfjsLib.PDFDocumentProxy;
  try {
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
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
      statusMessage: 'This PDF could not be read. It may be damaged or incomplete.',
      pages: [],
    };
  }

  const pages: SourcePage[] = [];
  const scannedPageNumbers: number[] = [];

  for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
    const page = await doc.getPage(pageNum);
    const viewport = page.getViewport({ scale: 1.0 });
    const textContent = await page.getTextContent();

    let pageText = '';
    const spans: TextSpan[] = [];
    let lastY: number | null = null;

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

    const trimmed = pageText.trim();
    if (trimmed.length === 0) {
      scannedPageNumbers.push(pageNum);
    }

    pages.push({
      pageNumber: pageNum,
      pageLabel: `Page ${pageNum}`,
      text: trimmed,
      spans: spans.length > 0 ? spans : undefined,
      hasExactPositions: spans.length > 0,
      isScannedOrEmpty: trimmed.length === 0,
    });
  }

  // Attempt OCR on scanned/empty pages if Gemini is configured
  if (scannedPageNumbers.length > 0 && config.geminiApiKey) {
    const ocrResults = await ocrScannedPdfWithGemini(buffer, scannedPageNumbers);
    for (const p of pages) {
      const ocr = ocrResults.get(p.pageNumber);
      if (ocr && ocr.text) {
        p.text = ocr.text;
        p.hasExactPositions = false;
        p.isScannedOrEmpty = false;
        p.legibilityNote =
          ocr.note || 'Text read via OCR from scanned page; exact inline highlights are unavailable.';
      }
    }
  }

  const unreadablePages = pages.filter((p) => !p.text).map((p) => p.pageNumber);
  if (unreadablePages.length === pages.length) {
    return {
      status: 'error',
      statusMessage: config.geminiApiKey
        ? 'No readable text was found in this PDF (it may be blank or unreadable scanned pages).'
        : 'This PDF appears to contain scanned images with no selectable text. Add a GEMINI_API_KEY in .env to enable OCR.',
      pages: [],
    };
  }

  if (unreadablePages.length > 0) {
    return {
      status: 'partial',
      statusMessage: `Read ${pages.length - unreadablePages.length} of ${pages.length} pages.`,
      warning: `Page(s) ${unreadablePages.join(', ')} had no selectable text and could not be read.`,
      pages,
    };
  }

  const ocrCount = pages.filter((p) => !p.hasExactPositions && p.text).length;
  if (ocrCount > 0) {
    return {
      status: 'ready',
      statusMessage: `Read all ${pages.length} page${pages.length === 1 ? '' : 's'} (${ocrCount} via OCR).`,
      warning: 'Some scanned pages were read with OCR; previews will show the page and quote the passage.',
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
- Never guess or invent unreadable words. If something is blurry or unclear, mark legibility as "uncertain" and explain in legibilityNote.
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
      const response = await ai.models.generateContent({
        model: config.geminiModel,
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
        parsed = JSON.parse(response.text.trim()) as ImageOcrPayload;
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
        if (content) parsed = JSON.parse(content) as ImageOcrPayload;
      }
    }
  } catch {
    return {
      status: 'error',
      statusMessage: 'Could not read this image right now. Please try again.',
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
      'This image includes handwriting or unclear areas. Please check the original image to be sure.'
    : undefined;

  return {
    status: parsed.legibility === 'uncertain' ? 'partial' : 'ready',
    statusMessage: uncertain ? 'Ready (check image quality)' : 'Ready · Image text read',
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
