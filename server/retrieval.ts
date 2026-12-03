import type {
  ChatMessage,
  Citation,
  NormalizedRect,
  SourceDocument,
  SourcePage,
} from './types.js';

export interface RetrievedPassage {
  passageId: string;
  sourceId: string;
  sourceName: string;
  sourceKind: SourceDocument['kind'];
  pageNumber: number;
  pageLabel: string;
  text: string;
  legibilityNote?: string;
  score: number;
}

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'by', 'can', 'did', 'do', 'does',
  'for', 'from', 'had', 'has', 'have', 'he', 'her', 'here', 'hers', 'him',
  'his', 'how', 'i', 'if', 'in', 'into', 'is', 'it', 'its', 'me', 'my', 'no',
  'not', 'of', 'on', 'or', 'our', 'ours', 'out', 'she', 'so', 'some', 'such',
  'that', 'the', 'their', 'theirs', 'them', 'then', 'there', 'these', 'they',
  'this', 'those', 'to', 'too', 'up', 'us', 'was', 'we', 'were', 'what',
  'when', 'where', 'which', 'who', 'whom', 'why', 'will', 'with', 'would',
  'you', 'your', 'yours',
]);

const META_FOLLOWUP_WORDS = new Set([
  'define', 'definition', 'mean', 'meaning', 'explain', 'simply', 'simple',
  'shorter', 'short', 'summarize', 'summary', 'main', 'points', 'point',
  'next', 'one', 'again', 'example', 'examples', 'tell', 'more', 'elaborate',
]);

const SHORT_FOLLOWUP_PATTERN =
  /^(define|definition|what does (it|that|this) mean|meaning|explain(\s+(it|that|this))?(\s+simply|\s+again)?|can you explain(\s+(that|it|this))?(\s+again)?|make (it|that) shorter|shorter|summarize|give me the main points|main points|what about the next one|next one|give (me )?an example|example)\b/i;

function expandTokenVariants(token: string): string[] {
  const variants = new Set<string>([token]);
  if (token.endsWith('ies') && token.length > 4) {
    variants.add(`${token.slice(0, -3)}y`);
  } else if (token.endsWith('es') && token.length > 4) {
    variants.add(token.slice(0, -2));
  } else if (token.endsWith('s') && token.length > 3) {
    variants.add(token.slice(0, -1));
  }
  if (token.endsWith('ing') && token.length > 5) {
    variants.add(token.slice(0, -3));
  }
  if (token.endsWith('ed') && token.length > 4) {
    variants.add(token.slice(0, -2));
  }
  if (token.endsWith('tion') && token.length > 6) {
    variants.add(token.slice(0, -4));
  }
  return Array.from(variants);
}

export function resolveFollowUpQuery(
  question: string,
  history: ChatMessage[],
): {
  retrievalQuery: string;
  isShortFollowUp: boolean;
  topicKeywords: string[];
} {
  const trimmed = question.trim();
  const baseTokens = tokenize(trimmed).filter((t) => !META_FOLLOWUP_WORDS.has(t));
  const isShortFollowUp =
    SHORT_FOLLOWUP_PATTERN.test(trimmed) ||
    (trimmed.split(/\s+/).length <= 5 && baseTokens.length === 0);

  if (!isShortFollowUp || history.length === 0) {
    return {
      retrievalQuery: trimmed,
      isShortFollowUp,
      topicKeywords: baseTokens,
    };
  }

  const recent = history.slice(-4);
  const topicSet = new Set<string>(baseTokens);
  for (let i = recent.length - 1; i >= 0; i--) {
    const msgTokens = tokenize(recent[i].content).filter(
      (t) => !META_FOLLOWUP_WORDS.has(t) && t.length >= 3,
    );
    for (const t of msgTokens) {
      topicSet.add(t);
      if (topicSet.size >= 10) break;
    }
    if (topicSet.size >= 10) break;
  }

  const topicKeywords = Array.from(topicSet);
  const retrievalQuery = topicKeywords.length > 0
    ? `${trimmed} ${topicKeywords.join(' ')}`
    : trimmed;

  return {
    retrievalQuery,
    isShortFollowUp: true,
    topicKeywords,
  };
}

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP_WORDS.has(w));
}

function chunkText(text: string, chunkSize = 950, overlap = 160): string[] {
  const clean = text.trim();
  if (!clean) return [];
  if (clean.length <= chunkSize) return [clean];

  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(clean.length, start + chunkSize);
    if (end < clean.length) {
      const lastSpace = clean.lastIndexOf(' ', end);
      if (lastSpace > start + chunkSize * 0.6) {
        end = lastSpace;
      }
    }
    const piece = clean.slice(start, end).trim();
    if (piece) chunks.push(piece);
    if (end >= clean.length) break;
    start = Math.max(0, end - overlap);
  }
  return chunks;
}

export function retrieveRelevantPassages(
  sources: SourceDocument[],
  query: string,
  maxPassages = 14,
): RetrievedPassage[] {
  const queryTokens = tokenize(query);
  const queryLower = query.toLowerCase().trim();
  const allPassages: RetrievedPassage[] = [];

  for (const source of sources) {
    if (source.status === 'error') continue;
    for (const page of source.pages) {
      if (!page.text.trim()) continue;
      const chunks = chunkText(page.text);
      chunks.forEach((chunk, idx) => {
        const lower = chunk.toLowerCase();
        let score = 0;

        if (queryLower.length >= 4 && lower.includes(queryLower)) {
          score += 10;
        }

        const chunkTokens = new Set(tokenize(chunk));
        let matchedTerms = 0;
        for (const qt of queryTokens) {
          const variants = expandTokenVariants(qt);
          if (variants.some((v) => chunkTokens.has(v))) {
            matchedTerms++;
            score += 2.5;
          } else if (variants.some((v) => lower.includes(v))) {
            matchedTerms++;
            score += 1.2;
          }
        }

        if (queryTokens.length > 0 && matchedTerms === queryTokens.length) {
          score += 4;
        }

        // Small baseline score so very short documents or broad questions ("summarize") still get passages
        if (score === 0 && queryTokens.length <= 2) {
          score = 0.25;
        } else if (score === 0) {
          score = 0.05;
        }

        allPassages.push({
          passageId: `${source.id}:p${page.pageNumber}:c${idx + 1}`,
          sourceId: source.id,
          sourceName: source.name,
          sourceKind: source.kind,
          pageNumber: page.pageNumber,
          pageLabel: page.pageLabel,
          text: chunk,
          legibilityNote: page.legibilityNote,
          score,
        });
      });
    }
  }

  allPassages.sort((a, b) => b.score - a.score);

  // Ensure diversity across sources so disagreements/multiple docs are surfaced
  const selected: RetrievedPassage[] = [];
  const perSourceCount = new Map<string, number>();
  const maxPerSource = Math.max(4, Math.ceil(maxPassages / Math.max(1, sources.length)) + 2);

  for (const p of allPassages) {
    if (selected.length >= maxPassages) break;
    const count = perSourceCount.get(p.sourceId) || 0;
    if (count < maxPerSource) {
      selected.push(p);
      perSourceCount.set(p.sourceId, count + 1);
    }
  }

  return selected;
}

function normalizeForMatch(text: string): string {
  return text.toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * Finds the character range [start, end] in `pageText` that best matches `quote`.
 * Returns null if the quote cannot be verified on the page.
 */
export function findQuoteRangeInPage(
  pageText: string,
  quote: string,
): { start: number; end: number; verifiedQuote: string } | null {
  const cleanQuote = quote.trim();
  if (!cleanQuote || !pageText) return null;

  // 1. Direct case-insensitive match
  const lowerPage = pageText.toLowerCase();
  const lowerQuote = cleanQuote.toLowerCase();
  const directIdx = lowerPage.indexOf(lowerQuote);
  if (directIdx >= 0) {
    return {
      start: directIdx,
      end: directIdx + cleanQuote.length,
      verifiedQuote: pageText.slice(directIdx, directIdx + cleanQuote.length),
    };
  }

  // 2. Normalized whitespace match mapped back to original indices
  const normChars: string[] = [];
  const origIndices: number[] = [];
  let inSpace = true;
  for (let i = 0; i < pageText.length; i++) {
    const ch = pageText[i];
    if (/\s/.test(ch)) {
      if (!inSpace) {
        normChars.push(' ');
        origIndices.push(i);
        inSpace = true;
      }
    } else {
      normChars.push(ch.toLowerCase());
      origIndices.push(i);
      inSpace = false;
    }
  }
  const normPage = normChars.join('');
  const normQuote = normalizeForMatch(cleanQuote);

  if (normQuote.length >= 8) {
    const idx = normPage.indexOf(normQuote);
    if (idx >= 0) {
      const start = origIndices[idx];
      const endPos = Math.min(origIndices.length - 1, idx + normQuote.length - 1);
      const end = origIndices[endPos] + 1;
      return {
        start,
        end,
        verifiedQuote: pageText.slice(start, end),
      };
    }
  }

  // 3. Fallback: try matching a 4+ word window from the quote
  const words = normQuote.split(' ').filter(Boolean);
  if (words.length >= 4) {
    for (let wLen = Math.min(8, words.length); wLen >= 4; wLen--) {
      for (let wStart = 0; wStart <= words.length - wLen; wStart++) {
        const sub = words.slice(wStart, wStart + wLen).join(' ');
        if (sub.length < 12) continue;
        const idx = normPage.indexOf(sub);
        if (idx >= 0) {
          const start = origIndices[idx];
          const endPos = Math.min(origIndices.length - 1, idx + sub.length - 1);
          const end = origIndices[endPos] + 1;
          return {
            start,
            end,
            verifiedQuote: pageText.slice(start, end),
          };
        }
      }
    }
  }

  // 4. Last check for very short quotes (1-3 words) if they appear literally
  if (words.length > 0 && words.length <= 3 && normQuote.length >= 3) {
    const idx = normPage.indexOf(normQuote);
    if (idx >= 0) {
      const start = origIndices[idx];
      const endPos = Math.min(origIndices.length - 1, idx + normQuote.length - 1);
      const end = origIndices[endPos] + 1;
      return {
        start,
        end,
        verifiedQuote: pageText.slice(start, end),
      };
    }
  }

  return null;
}

function mergeLineRects(rects: NormalizedRect[]): NormalizedRect[] {
  if (rects.length <= 1) return rects;
  const sorted = [...rects].sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: NormalizedRect[] = [];

  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (
      prev &&
      Math.abs(prev.y - r.y) < Math.max(prev.height, r.height) * 0.55 &&
      r.x <= prev.x + prev.width + 0.025
    ) {
      const minX = Math.min(prev.x, r.x);
      const minY = Math.min(prev.y, r.y);
      const maxX = Math.max(prev.x + prev.width, r.x + r.width);
      const maxY = Math.max(prev.y + prev.height, r.y + r.height);
      prev.x = minX;
      prev.y = minY;
      prev.width = maxX - minX;
      prev.height = maxY - minY;
    } else {
      merged.push({ ...r });
    }
  }
  return merged;
}

export function buildVerifiedCitation(
  source: SourceDocument,
  page: SourcePage,
  quote: string,
  citationId: string,
): Citation | null {
  const match = findQuoteRangeInPage(page.text, quote);
  if (!match) {
    return null;
  }

  let rects: NormalizedRect[] = [];
  if (page.hasExactPositions && page.spans && page.spans.length > 0) {
    const overlapping = page.spans
      .filter((s) => s.endOffset > match.start && s.startOffset < match.end)
      .map((s) => s.rect);
    rects = mergeLineRects(overlapping);
  }

  const hasExactHighlight = rects.length > 0;
  let highlightNote: string | undefined;
  if (!hasExactHighlight) {
    if (source.kind === 'pdf' || source.kind === 'image') {
      highlightNote =
        'Exact highlight positions are not available for this page; showing the full page and quoted passage below.';
    }
  }

  return {
    id: citationId,
    sourceId: source.id,
    sourceName: source.name,
    sourceKind: source.kind,
    pageNumber: page.pageNumber,
    pageLabel: page.pageLabel,
    quote: match.verifiedQuote,
    rects,
    hasExactHighlight,
    highlightNote,
  };
}
