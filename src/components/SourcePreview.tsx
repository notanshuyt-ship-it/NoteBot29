import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  ExternalLink,
  FileText,
  Image as ImageIcon,
  Maximize2,
  StickyNote,
  X,
} from 'lucide-react';
import { fetchPageDetail, getAuthHeaders, getSourceFileUrl } from '../api';
import type { Citation, PageDetailResponse } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PageGroup {
  key: string;
  sourceId: string;
  sourceName: string;
  sourceKind: Citation['sourceKind'];
  pageNumber: number;
  pageLabel: string;
  citations: Array<{ citation: Citation; index: number }>;
}

function groupCitationsByPage(citations: Citation[]): PageGroup[] {
  const map = new Map<string, PageGroup>();
  citations.forEach((cit, idx) => {
    const key = `${cit.sourceId}:${cit.pageNumber}`;
    let group = map.get(key);
    if (!group) {
      group = {
        key,
        sourceId: cit.sourceId,
        sourceName: cit.sourceName,
        sourceKind: cit.sourceKind,
        pageNumber: cit.pageNumber,
        pageLabel: cit.pageLabel,
        citations: [],
      };
      map.set(key, group);
    }
    group.citations.push({ citation: cit, index: idx + 1 });
  });
  return Array.from(map.values());
}

function PdfPageCanvas({
  sourceId,
  pageNumber,
  citations,
  scale = 1.35,
}: {
  sourceId: string;
  pageNumber: number;
  citations: Array<{ citation: Citation; index: number }>;
  scale?: number;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let loadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    async function renderPage() {
      setLoading(true);
      setError(null);
      try {
        const url = getSourceFileUrl(sourceId);
        loadingTask = pdfjsLib.getDocument({ url, httpHeaders: getAuthHeaders() });
        const pdf = await loadingTask.promise;
        if (cancelled) return;

        const safePage = Math.max(1, Math.min(pageNumber, pdf.numPages));
        const page = await pdf.getPage(safePage);
        if (cancelled) return;

        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = viewport.width;
        canvas.height = viewport.height;

        await page.render({ canvasContext: ctx, canvas, viewport }).promise;
        if (!cancelled) setLoading(false);
      } catch {
        if (!cancelled) {
          setError('Could not load this PDF page preview.');
          setLoading(false);
        }
      }
    }

    renderPage();
    return () => {
      cancelled = true;
      loadingTask?.destroy().catch(() => {});
    };
  }, [sourceId, pageNumber, scale]);

  return (
    <div className="nb-visual-frame">
      {loading && <div className="nb-preview-status">Loading page {pageNumber}…</div>}
      {error && (
        <div className="nb-preview-error">
          <AlertCircle size={16} />
          <span>{error}</span>
        </div>
      )}
      <div className="nb-canvas-wrap" style={{ display: error ? 'none' : 'inline-block' }}>
        <canvas ref={canvasRef} className="nb-pdf-canvas" />
        {!loading &&
          citations.map(({ citation, index }) =>
            citation.hasExactHighlight
              ? citation.rects.map((r, rIdx) => (
                  <div
                    key={`${citation.id}-${rIdx}`}
                    className="nb-highlight-box"
                    style={{
                      left: `${r.x * 100}%`,
                      top: `${r.y * 100}%`,
                      width: `${r.width * 100}%`,
                      height: `${r.height * 100}%`,
                    }}
                    title={`Passage [${index}]`}
                  >
                    {rIdx === 0 && <span className="nb-highlight-badge">[{index}]</span>}
                  </div>
                ))
              : null,
          )}
      </div>
    </div>
  );
}

function ImagePageView({
  sourceId,
  sourceName,
  citations,
}: {
  sourceId: string;
  sourceName: string;
  citations: Array<{ citation: Citation; index: number }>;
}) {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    setError(false);
    setBlobUrl(null);

    fetch(getSourceFileUrl(sourceId), { headers: getAuthHeaders() })
      .then((res) => {
        if (!res.ok) throw new Error('Failed to load image');
        return res.blob();
      })
      .then((blob) => {
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setBlobUrl(objectUrl);
      })
      .catch(() => {
        if (!cancelled) setError(true);
      });

    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [sourceId]);

  return (
    <div className="nb-visual-frame">
      {error ? (
        <div className="nb-preview-error">
          <AlertCircle size={16} />
          <span>Could not load original image.</span>
        </div>
      ) : !blobUrl ? (
        <div className="nb-preview-status">Loading original image…</div>
      ) : (
        <div className="nb-canvas-wrap">
          <img
            src={blobUrl}
            alt={`Original image: ${sourceName}`}
            className="nb-image-preview"
            onError={() => setError(true)}
          />
          {citations.map(({ citation, index }) =>
            citation.hasExactHighlight
              ? citation.rects.map((r, rIdx) => (
                  <div
                    key={`${citation.id}-${rIdx}`}
                    className="nb-highlight-box"
                    style={{
                      left: `${r.x * 100}%`,
                      top: `${r.y * 100}%`,
                      width: `${r.width * 100}%`,
                      height: `${r.height * 100}%`,
                    }}
                    title={`Passage [${index}]`}
                  >
                    {rIdx === 0 && <span className="nb-highlight-badge">[{index}]</span>}
                  </div>
                ))
              : null,
          )}
        </div>
      )}
    </div>
  );
}

function TextPageView({
  sourceId,
  pageNumber,
  citations,
}: {
  sourceId: string;
  pageNumber: number;
  citations: Array<{ citation: Citation; index: number }>;
}) {
  const [detail, setDetail] = useState<PageDetailResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setError(null);
    fetchPageDetail(sourceId, pageNumber)
      .then((d) => {
        if (!cancelled) setDetail(d);
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Could not load source text.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sourceId, pageNumber]);

  const highlightedNodes = useMemo(() => {
    if (!detail?.text) return null;
    const text = detail.text;
    const lowerText = text.toLowerCase();

    interface Range {
      start: number;
      end: number;
      index: number;
    }
    const ranges: Range[] = [];
    for (const { citation, index } of citations) {
      const q = citation.quote.trim();
      if (!q) continue;
      const pos = lowerText.indexOf(q.toLowerCase());
      if (pos >= 0) {
        ranges.push({ start: pos, end: pos + q.length, index });
      }
    }

    if (ranges.length === 0) {
      return <span>{text}</span>;
    }

    ranges.sort((a, b) => a.start - b.start);
    const parts: React.ReactNode[] = [];
    let cursor = 0;

    ranges.forEach((r, i) => {
      if (r.start < cursor) return;
      if (r.start > cursor) {
        parts.push(<span key={`t-${i}`}>{text.slice(cursor, r.start)}</span>);
      }
      parts.push(
        <mark key={`m-${i}`} className="nb-inline-mark">
          <span className="nb-inline-badge">[{r.index}]</span>
          {text.slice(r.start, r.end)}
        </mark>,
      );
      cursor = r.end;
    });

    if (cursor < text.length) {
      parts.push(<span key="t-end">{text.slice(cursor)}</span>);
    }
    return parts;
  }, [detail, citations]);

  if (error) {
    return (
      <div className="nb-preview-error">
        <AlertCircle size={16} />
        <span>{error}</span>
      </div>
    );
  }

  if (!detail) {
    return <div className="nb-preview-status">Loading source passage…</div>;
  }

  return (
    <div className="nb-text-page">
      <pre className="nb-text-pre">{highlightedNodes}</pre>
    </div>
  );
}

function KindIcon({ kind }: { kind: Citation['sourceKind'] }) {
  if (kind === 'image') return <ImageIcon size={14} />;
  if (kind === 'note') return <StickyNote size={14} />;
  return <FileText size={14} />;
}

export function SourcePreviewPanel({
  citations,
  activeKey,
  onSelectKey,
  onExpand,
}: {
  citations: Citation[];
  activeKey?: string;
  onSelectKey?: (key: string) => void;
  onExpand: (group: PageGroup) => void;
}) {
  const groups = useMemo(() => groupCitationsByPage(citations), [citations]);
  const [internalKey, setInternalKey] = useState(groups[0]?.key || '');

  const currentKey = activeKey && groups.some((g) => g.key === activeKey) ? activeKey : internalKey;
  const activeGroup = groups.find((g) => g.key === currentKey) || groups[0];

  useEffect(() => {
    if (groups.length > 0 && !groups.some((g) => g.key === internalKey)) {
      setInternalKey(groups[0].key);
    }
  }, [groups, internalKey]);

  if (!activeGroup) return null;

  const missingExactHighlight = activeGroup.citations.some(
    ({ citation }) =>
      (citation.sourceKind === 'pdf' || citation.sourceKind === 'image') &&
      !citation.hasExactHighlight,
  );

  return (
    <section className="nb-preview-panel" aria-label="Source page preview">
      <div className="nb-preview-header">
        <div className="nb-preview-title">
          <KindIcon kind={activeGroup.sourceKind} />
          <span className="nb-preview-docname">{activeGroup.sourceName}</span>
          <span className="nb-preview-pagetag">{activeGroup.pageLabel}</span>
        </div>
        <button
          type="button"
          className="nb-icon-text-btn"
          onClick={() => onExpand(activeGroup)}
          aria-label={`Open larger view of ${activeGroup.sourceName} ${activeGroup.pageLabel}`}
        >
          <Maximize2 size={14} />
          <span>Larger view</span>
        </button>
      </div>

      {groups.length > 1 && (
        <div className="nb-preview-tabs" role="tablist" aria-label="Cited pages">
          {groups.map((g) => {
            const selected = g.key === activeGroup.key;
            return (
              <button
                key={g.key}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`nb-preview-tab ${selected ? 'is-active' : ''}`}
                onClick={() => {
                  setInternalKey(g.key);
                  onSelectKey?.(g.key);
                }}
              >
                {g.sourceName} · {g.pageLabel}
              </button>
            );
          })}
        </div>
      )}

      <div
        className="nb-preview-body"
        onClick={() => onExpand(activeGroup)}
        role="button"
        tabIndex={0}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            onExpand(activeGroup);
          }
        }}
        aria-label="Click to open larger preview"
      >
        {activeGroup.sourceKind === 'pdf' && (
          <PdfPageCanvas
            sourceId={activeGroup.sourceId}
            pageNumber={activeGroup.pageNumber}
            citations={activeGroup.citations}
            scale={1.15}
          />
        )}
        {activeGroup.sourceKind === 'image' && (
          <ImagePageView
            sourceId={activeGroup.sourceId}
            sourceName={activeGroup.sourceName}
            citations={activeGroup.citations}
          />
        )}
        {(activeGroup.sourceKind === 'docx' ||
          activeGroup.sourceKind === 'txt' ||
          activeGroup.sourceKind === 'note') && (
          <TextPageView
            sourceId={activeGroup.sourceId}
            pageNumber={activeGroup.pageNumber}
            citations={activeGroup.citations}
          />
        )}
      </div>

      {missingExactHighlight && (
        <div className="nb-preview-fallback-box">
          <p className="nb-preview-fallback-note">
            Exact highlight boxes aren’t available for this page, so here is the exact quoted
            passage from {activeGroup.pageLabel}:
          </p>
          {activeGroup.citations.map(({ citation, index }) => (
            <blockquote key={citation.id} className="nb-quoted-passage">
              <span className="nb-inline-badge">[{index}]</span> “{citation.quote}”
            </blockquote>
          ))}
        </div>
      )}
    </section>
  );
}

export function SourcePreviewModal({
  group,
  onClose,
}: {
  group: PageGroup | null;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!group) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [group, onClose]);

  if (!group) return null;

  return (
    <div
      className="nb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`${group.sourceName} ${group.pageLabel}`}
      onClick={onClose}
    >
      <div className="nb-modal-card nb-modal-large" onClick={(e) => e.stopPropagation()}>
        <div className="nb-modal-header">
          <div className="nb-preview-title">
            <KindIcon kind={group.sourceKind} />
            <strong>{group.sourceName}</strong>
            <span className="nb-preview-pagetag">{group.pageLabel}</span>
          </div>
          <div className="nb-modal-actions">
            {(group.sourceKind === 'pdf' || group.sourceKind === 'image') && (
              <button
                type="button"
                className="nb-icon-text-btn"
                onClick={async () => {
                  const res = await fetch(getSourceFileUrl(group.sourceId), {
                    headers: getAuthHeaders(),
                  });
                  if (res.ok) {
                    const blob = await res.blob();
                    const url = URL.createObjectURL(blob);
                    window.open(url, '_blank', 'noopener,noreferrer');
                  }
                }}
              >
                <ExternalLink size={14} />
                <span>Open original</span>
              </button>
            )}
            <button
              type="button"
              className="nb-icon-btn"
              onClick={onClose}
              aria-label="Close preview"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        <div className="nb-modal-scroll">
          {group.sourceKind === 'pdf' && (
            <PdfPageCanvas
              sourceId={group.sourceId}
              pageNumber={group.pageNumber}
              citations={group.citations}
              scale={1.75}
            />
          )}
          {group.sourceKind === 'image' && (
            <ImagePageView
              sourceId={group.sourceId}
              sourceName={group.sourceName}
              citations={group.citations}
            />
          )}
          {(group.sourceKind === 'docx' ||
            group.sourceKind === 'txt' ||
            group.sourceKind === 'note') && (
            <TextPageView
              sourceId={group.sourceId}
              pageNumber={group.pageNumber}
              citations={group.citations}
            />
          )}

          <div className="nb-modal-passages">
            <h4>Supporting passages on this page</h4>
            {group.citations.map(({ citation, index }) => (
              <blockquote key={citation.id} className="nb-quoted-passage">
                <span className="nb-inline-badge">[{index}]</span> “{citation.quote}”
              </blockquote>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
