import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileText,
  Highlighter,
  Image as ImageIcon,
  Maximize2,
  Pencil,
  Plus,
  RotateCcw,
  StickyNote,
  Trash2,
  X,
} from 'lucide-react';
import { fetchPageDetail, getAuthHeaders, getSourceFileUrl } from '../api';
import type { Citation, NormalizedRect, PageDetailResponse } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export type AnnotationMarkerStyle = 'highlight' | 'underline' | 'circle';

export interface PageAnnotation {
  id: string;
  type: 'ai' | 'user';
  label: string;
  text: string;
  bubbleX: number; // 0..1
  bubbleY: number; // 0..1
  targetRect?: NormalizedRect;
  markerStyle: AnnotationMarkerStyle;
  citationIndex?: number;
}

export interface PageGroup {
  key: string;
  sourceId: string;
  sourceName: string;
  sourceKind: Citation['sourceKind'];
  pageNumber: number;
  pageLabel: string;
  citations: Array<{ citation: Citation; index: number }>;
}

const ANNOTATIONS_STORAGE_KEY = 'notbot_annotations_v1';

function loadSavedAnnotations(storageId: string): PageAnnotation[] | null {
  try {
    const raw = localStorage.getItem(ANNOTATIONS_STORAGE_KEY);
    if (!raw) return null;
    const map = JSON.parse(raw) as Record<string, PageAnnotation[]>;
    return map[storageId] || null;
  } catch {
    return null;
  }
}

function persistAnnotations(storageId: string, list: PageAnnotation[]) {
  try {
    const raw = localStorage.getItem(ANNOTATIONS_STORAGE_KEY);
    const map = raw ? (JSON.parse(raw) as Record<string, PageAnnotation[]>) : {};
    map[storageId] = list;
    localStorage.setItem(ANNOTATIONS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // ignore storage quota errors
  }
}

function buildInitialAnnotations(
  group: PageGroup,
  shortAnswer: string,
): PageAnnotation[] {
  const list: PageAnnotation[] = [];
  const exactCitations = group.citations.filter(
    ({ citation }) => citation.hasExactHighlight && citation.rects.length > 0,
  );

  // Place at most 2 clean AI explanation bubbles so the page stays readable
  exactCitations.slice(0, 2).forEach(({ citation, index }, idx) => {
    const target = citation.rects[0];
    const placeBelow = target.y < 0.62;
    const bubbleY = placeBelow
      ? Math.min(0.82, target.y + target.height + 0.08 + idx * 0.04)
      : Math.max(0.03, target.y - 0.17);
    const bubbleX = Math.min(0.62, Math.max(0.03, target.x));

    const concise =
      shortAnswer.length > 130 ? `${shortAnswer.slice(0, 127).trim()}…` : shortAnswer;
    const label = /\bis\b|\bmeans\b|\bdefined as\b/i.test(shortAnswer)
      ? 'Definition'
      : 'Key idea';

    list.push({
      id: `ai-${citation.id}`,
      type: 'ai',
      label,
      text: idx === 0 ? concise : `Supports point [${index}] on ${group.pageLabel}.`,
      bubbleX,
      bubbleY,
      targetRect: target,
      markerStyle: 'highlight',
      citationIndex: index,
    });
  });

  return list;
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

function AnnotationOverlayLayer({
  annotations,
  citations,
  showAnnotations,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: {
  annotations: PageAnnotation[];
  citations: Array<{ citation: Citation; index: number }>;
  showAnnotations: boolean;
  onUpdateAnnotation: (id: string, patch: Partial<PageAnnotation>) => void;
  onDeleteAnnotation: (id: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const [editText, setEditText] = useState('');
  const dragOffsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });

  if (!showAnnotations) return null;

  // Map citationIndex -> markerStyle from annotations
  const styleByIndex = new Map<number, AnnotationMarkerStyle>();
  for (const ann of annotations) {
    if (ann.citationIndex !== undefined) {
      styleByIndex.set(ann.citationIndex, ann.markerStyle);
    }
  }

  function handlePointerDown(e: React.PointerEvent, ann: PageAnnotation) {
    if ((e.target as HTMLElement).closest('button, input, textarea, select')) return;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width;
    const py = (e.clientY - rect.top) / rect.height;
    dragOffsetRef.current = { dx: px - ann.bubbleX, dy: py - ann.bubbleY };
    setDraggingId(ann.id);
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e: React.PointerEvent, annId: string) {
    if (draggingId !== annId) return;
    const container = containerRef.current;
    if (!container) return;
    const rect = container.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width - dragOffsetRef.current.dx;
    const py = (e.clientY - rect.top) / rect.height - dragOffsetRef.current.dy;
    onUpdateAnnotation(annId, {
      bubbleX: Math.max(0.02, Math.min(0.68, px)),
      bubbleY: Math.max(0.02, Math.min(0.84, py)),
    });
  }

  function handlePointerUp(e: React.PointerEvent) {
    if (draggingId) {
      setDraggingId(null);
      try {
        (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
      } catch {
        // ignore
      }
    }
  }

  return (
    <div ref={containerRef} className="nb-overlay-layer">
      {/* 1. Highlight / Underline / Circle markers at exact coordinates */}
      {citations.map(({ citation, index }) => {
        if (!citation.hasExactHighlight) return null;
        const markerStyle = styleByIndex.get(index) || 'highlight';
        return citation.rects.map((r, rIdx) => (
          <div
            key={`${citation.id}-${rIdx}`}
            className={`nb-marker nb-marker-${markerStyle}`}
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
        ));
      })}

      {/* 2. Curved SVG Arrows connecting explanation bubbles to exact targets */}
      <svg
        className="nb-arrow-svg"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <defs>
          <marker
            id="nbArrowHead"
            markerWidth="6"
            markerHeight="6"
            refX="5"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L6,3 L0,6 Z" fill="#0071e3" />
          </marker>
        </defs>
        {annotations.map((ann) => {
          if (!ann.targetRect) return null;
          const bx = (ann.bubbleX + 0.14) * 100;
          const by =
            ann.bubbleY < ann.targetRect.y
              ? (ann.bubbleY + 0.08) * 100
              : ann.bubbleY * 100;
          const tx = (ann.targetRect.x + ann.targetRect.width * 0.5) * 100;
          const ty =
            ann.bubbleY < ann.targetRect.y
              ? ann.targetRect.y * 100
              : (ann.targetRect.y + ann.targetRect.height) * 100;
          const cx = (bx + tx) / 2;
          const cy = by + (ty - by) * 0.25;
          return (
            <path
              key={`arrow-${ann.id}`}
              d={`M ${bx} ${by} Q ${cx} ${cy} ${tx} ${ty}`}
              fill="none"
              stroke="#0071e3"
              strokeWidth="0.65"
              strokeDasharray={ann.type === 'user' ? '1.5 1.2' : undefined}
              markerEnd="url(#nbArrowHead)"
            />
          );
        })}
      </svg>

      {/* 3. Draggable Explanation Bubbles & User Notes */}
      {annotations.map((ann) => {
        const isEditing = editingId === ann.id;
        return (
          <div
            key={ann.id}
            className={`nb-ann-bubble ${ann.type === 'user' ? 'is-user' : 'is-ai'} ${
              draggingId === ann.id ? 'is-dragging' : ''
            }`}
            style={{
              left: `${ann.bubbleX * 100}%`,
              top: `${ann.bubbleY * 100}%`,
            }}
            onPointerDown={(e) => handlePointerDown(e, ann)}
            onPointerMove={(e) => handlePointerMove(e, ann.id)}
            onPointerUp={handlePointerUp}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="nb-ann-head">
              <span className="nb-ann-tag">
                {ann.type === 'ai' ? `Notebot · ${ann.label}` : `Your note · ${ann.label}`}
              </span>
              <div className="nb-ann-tools">
                {ann.citationIndex !== undefined && (
                  <button
                    type="button"
                    className="nb-ann-tool-btn"
                    title="Cycle marker style (Highlight / Underline / Circle)"
                    aria-label="Change highlight style"
                    onClick={() => {
                      const next: Record<AnnotationMarkerStyle, AnnotationMarkerStyle> = {
                        highlight: 'underline',
                        underline: 'circle',
                        circle: 'highlight',
                      };
                      onUpdateAnnotation(ann.id, { markerStyle: next[ann.markerStyle] });
                    }}
                  >
                    <Highlighter size={11} />
                  </button>
                )}
                <button
                  type="button"
                  className="nb-ann-tool-btn"
                  title="Edit annotation"
                  aria-label="Edit annotation"
                  onClick={() => {
                    setEditingId(ann.id);
                    setEditLabel(ann.label);
                    setEditText(ann.text);
                  }}
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  className="nb-ann-tool-btn is-danger"
                  title="Remove annotation"
                  aria-label="Remove annotation"
                  onClick={() => onDeleteAnnotation(ann.id)}
                >
                  <Trash2 size={11} />
                </button>
              </div>
            </div>

            {isEditing ? (
              <form
                className="nb-ann-edit-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  onUpdateAnnotation(ann.id, {
                    label: editLabel.trim() || 'Note',
                    text: editText.trim() || ann.text,
                  });
                  setEditingId(null);
                }}
              >
                <input
                  type="text"
                  value={editLabel}
                  onChange={(e) => setEditLabel(e.target.value)}
                  placeholder="Label (e.g. Key idea)"
                />
                <textarea
                  rows={2}
                  value={editText}
                  onChange={(e) => setEditText(e.target.value)}
                />
                <div style={{ display: 'flex', gap: 4 }}>
                  <button type="submit" className="nb-btn nb-btn-primary nb-btn-xs">
                    Save
                  </button>
                  <button
                    type="button"
                    className="nb-btn nb-btn-soft nb-btn-xs"
                    onClick={() => setEditingId(null)}
                  >
                    Cancel
                  </button>
                </div>
              </form>
            ) : (
              <div className="nb-ann-body">{ann.text}</div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function PdfPageCanvas({
  sourceId,
  pageNumber,
  citations,
  annotations,
  showAnnotations,
  onUpdateAnnotation,
  onDeleteAnnotation,
  scale = 1.3,
}: {
  sourceId: string;
  pageNumber: number;
  citations: Array<{ citation: Citation; index: number }>;
  annotations: PageAnnotation[];
  showAnnotations: boolean;
  onUpdateAnnotation: (id: string, patch: Partial<PageAnnotation>) => void;
  onDeleteAnnotation: (id: string) => void;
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
        {!loading && (
          <AnnotationOverlayLayer
            annotations={annotations}
            citations={citations}
            showAnnotations={showAnnotations}
            onUpdateAnnotation={onUpdateAnnotation}
            onDeleteAnnotation={onDeleteAnnotation}
          />
        )}
      </div>
    </div>
  );
}

function ImagePageView({
  sourceId,
  sourceName,
  citations,
  annotations,
  showAnnotations,
  onUpdateAnnotation,
  onDeleteAnnotation,
}: {
  sourceId: string;
  sourceName: string;
  citations: Array<{ citation: Citation; index: number }>;
  annotations: PageAnnotation[];
  showAnnotations: boolean;
  onUpdateAnnotation: (id: string, patch: Partial<PageAnnotation>) => void;
  onDeleteAnnotation: (id: string) => void;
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
          <AnnotationOverlayLayer
            annotations={annotations}
            citations={citations}
            showAnnotations={showAnnotations}
            onUpdateAnnotation={onUpdateAnnotation}
            onDeleteAnnotation={onDeleteAnnotation}
          />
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

function exportAnnotatedStudyCopy(
  group: PageGroup,
  shortAnswer: string,
  annotations: PageAnnotation[],
) {
  const lines = [
    `# Annotated Study Copy — ${group.sourceName} (${group.pageLabel})`,
    '',
    '> **Original file unchanged:** All highlights and notes below are saved as a separate study copy.',
    '',
    '## Answer',
    shortAnswer,
    '',
    '## Supporting Quotes from Source',
    ...group.citations.map(({ citation, index }) => `- **[${index}]** "${citation.quote}"`),
    '',
    '## Added Annotations & Notes',
    ...(annotations.length > 0
      ? annotations.map(
          (a) =>
            `- **${a.type === 'ai' ? 'Notebot' : 'Your Note'} (${a.label}):** ${a.text}`,
        )
      : ['- (No annotations)']),
  ];

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `notbot-annotated-${group.pageLabel.replace(/\s+/g, '-').toLowerCase()}.md`;
  a.click();
  URL.revokeObjectURL(url);
}

export function SourcePreviewPanel({
  messageId,
  shortAnswer,
  citations,
  activeKey,
  onSelectKey,
  onExpand,
}: {
  messageId: string;
  shortAnswer: string;
  citations: Citation[];
  activeKey?: string;
  onSelectKey?: (key: string) => void;
  onExpand: (group: PageGroup) => void;
}) {
  const groups = useMemo(() => groupCitationsByPage(citations), [citations]);
  const [internalKey, setInternalKey] = useState(groups[0]?.key || '');

  const currentKey =
    activeKey && groups.some((g) => g.key === activeKey) ? activeKey : internalKey;
  const activeGroup = groups.find((g) => g.key === currentKey) || groups[0];

  const storageId = activeGroup ? `${messageId}:${activeGroup.key}` : '';
  const [annotations, setAnnotations] = useState<PageAnnotation[]>([]);
  const [showAnnotations, setShowAnnotations] = useState(true);
  const [feedbackToast, setFeedbackToast] = useState<string | null>(null);

  useEffect(() => {
    if (groups.length > 0 && !groups.some((g) => g.key === internalKey)) {
      setInternalKey(groups[0].key);
    }
  }, [groups, internalKey]);

  useEffect(() => {
    if (!activeGroup) return;
    const saved = loadSavedAnnotations(storageId);
    setAnnotations(saved ?? buildInitialAnnotations(activeGroup, shortAnswer));
  }, [storageId, activeGroup, shortAnswer]);

  if (!activeGroup) return null;

  function showFeedback(msg: string) {
    setFeedbackToast(msg);
    setTimeout(() => setFeedbackToast(null), 1800);
  }

  function updateAnnotation(id: string, patch: Partial<PageAnnotation>) {
    setAnnotations((prev) => {
      const next = prev.map((a) => (a.id === id ? { ...a, ...patch } : a));
      persistAnnotations(storageId, next);
      return next;
    });
  }

  function deleteAnnotation(id: string) {
    setAnnotations((prev) => {
      const next = prev.filter((a) => a.id !== id);
      persistAnnotations(storageId, next);
      return next;
    });
    showFeedback('Annotation removed');
  }

  function handleAddUserNote() {
    const note: PageAnnotation = {
      id: `user-${Date.now()}`,
      type: 'user',
      label: 'My note',
      text: 'Double-click or tap edit to write your note.',
      bubbleX: 0.08,
      bubbleY: 0.12,
      markerStyle: 'highlight',
    };
    setAnnotations((prev) => {
      const next = [...prev, note];
      persistAnnotations(storageId, next);
      return next;
    });
    setShowAnnotations(true);
    showFeedback('Note added — drag to move');
  }

  function handleResetAnnotations() {
    const fresh = buildInitialAnnotations(activeGroup, shortAnswer);
    setAnnotations(fresh);
    persistAnnotations(storageId, fresh);
    showFeedback('Annotations reset');
  }

  const missingExactHighlight = activeGroup.citations.some(
    ({ citation }) =>
      (citation.sourceKind === 'pdf' || citation.sourceKind === 'image') &&
      !citation.hasExactHighlight,
  );
  const isVisualPage =
    activeGroup.sourceKind === 'pdf' || activeGroup.sourceKind === 'image';

  return (
    <section className="nb-preview-panel" aria-label="Visual source page">
      <div className="nb-preview-header">
        <div className="nb-preview-title">
          <KindIcon kind={activeGroup.sourceKind} />
          <span className="nb-preview-docname">{activeGroup.sourceName}</span>
          <span className="nb-preview-pagetag">{activeGroup.pageLabel}</span>
        </div>

        <div className="nb-preview-tools">
          {isVisualPage && (
            <>
              <button
                type="button"
                className="nb-icon-text-btn"
                onClick={handleAddUserNote}
                title="Add a movable note on this page"
              >
                <Plus size={13} />
                <span>Add note</span>
              </button>
              <button
                type="button"
                className="nb-icon-text-btn"
                onClick={() => setShowAnnotations((v) => !v)}
                aria-pressed={showAnnotations}
              >
                <Highlighter size={13} />
                <span>{showAnnotations ? 'Hide notes' : 'Show notes'}</span>
              </button>
              <button
                type="button"
                className="nb-icon-text-btn"
                onClick={handleResetAnnotations}
                title="Reset annotations"
              >
                <RotateCcw size={13} />
              </button>
            </>
          )}
          <button
            type="button"
            className="nb-icon-text-btn"
            onClick={() => exportAnnotatedStudyCopy(activeGroup, shortAnswer, annotations)}
            title="Save annotated study copy"
          >
            <Download size={13} />
            <span className="nb-hide-xs">Save copy</span>
          </button>
          <button
            type="button"
            className="nb-icon-text-btn"
            onClick={() => onExpand(activeGroup)}
            aria-label={`Open larger view of ${activeGroup.sourceName} ${activeGroup.pageLabel}`}
          >
            <Maximize2 size={13} />
            <span>Larger</span>
          </button>
        </div>
      </div>

      {feedbackToast && (
        <div className="nb-ann-toast" role="status">
          {feedbackToast}
        </div>
      )}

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

      <div className="nb-preview-body">
        {activeGroup.sourceKind === 'pdf' && (
          <PdfPageCanvas
            sourceId={activeGroup.sourceId}
            pageNumber={activeGroup.pageNumber}
            citations={activeGroup.citations}
            annotations={annotations}
            showAnnotations={showAnnotations}
            onUpdateAnnotation={updateAnnotation}
            onDeleteAnnotation={deleteAnnotation}
            scale={1.25}
          />
        )}
        {activeGroup.sourceKind === 'image' && (
          <ImagePageView
            sourceId={activeGroup.sourceId}
            sourceName={activeGroup.sourceName}
            citations={activeGroup.citations}
            annotations={annotations}
            showAnnotations={showAnnotations}
            onUpdateAnnotation={updateAnnotation}
            onDeleteAnnotation={deleteAnnotation}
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
            Exact highlight positions aren’t available for this page, so here is the exact quoted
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
              annotations={[]}
              showAnnotations={true}
              onUpdateAnnotation={() => {}}
              onDeleteAnnotation={() => {}}
              scale={1.75}
            />
          )}
          {group.sourceKind === 'image' && (
            <ImagePageView
              sourceId={group.sourceId}
              sourceName={group.sourceName}
              citations={group.citations}
              annotations={[]}
              showAnnotations={true}
              onUpdateAnnotation={() => {}}
              onDeleteAnnotation={() => {}}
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
