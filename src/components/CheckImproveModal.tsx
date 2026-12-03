import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  BookmarkPlus,
  CheckCircle2,
  ExternalLink,
  HelpCircle,
  Loader2,
  SearchCheck,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react';
import { fetchPageDetail, runCheckAndImprove } from '../api';
import type {
  CheckImproveAction,
  CheckImproveResult,
  FactCheckVerdict,
  SourceSummary,
  UsageInfo,
} from '../types';

export interface CheckImproveInitialTarget {
  sourceId?: string;
  sourceName?: string;
  pageNumber?: number;
  pageLabel?: string;
  passage?: string;
}

function VerdictBadge({ verdict }: { verdict: FactCheckVerdict }) {
  const labels: Record<FactCheckVerdict, { text: string; cls: string }> = {
    supported: { text: 'Supported', cls: 'is-supported' },
    possibly_incorrect: { text: 'Possibly incorrect', cls: 'is-incorrect' },
    outdated: { text: 'Outdated', cls: 'is-outdated' },
    unable_to_verify: { text: 'Unable to verify', cls: 'is-unverified' },
  };
  const info = labels[verdict];
  return (
    <span className={`nb-verdict-badge ${info.cls}`}>
      {verdict === 'supported' && <CheckCircle2 size={14} />}
      {(verdict === 'possibly_incorrect' || verdict === 'outdated') && (
        <AlertTriangle size={14} />
      )}
      {verdict === 'unable_to_verify' && <HelpCircle size={14} />}
      <span>{info.text}</span>
    </span>
  );
}

export function CheckImproveModal({
  open,
  sources,
  initialTarget,
  onClose,
  onSaveAsStudyNote,
  onUsageUpdate,
}: {
  open: boolean;
  sources: SourceSummary[];
  initialTarget: CheckImproveInitialTarget | null;
  onClose: () => void;
  onSaveAsStudyNote: (title: string, content: string) => Promise<void>;
  onUsageUpdate: (usage: UsageInfo) => void;
}) {
  const readySources = sources.filter((s) => s.status !== 'error' && s.pages.length > 0);

  const [selectedSourceId, setSelectedSourceId] = useState('');
  const [selectedPageNum, setSelectedPageNum] = useState(1);
  const [passage, setPassage] = useState('');
  const [loadingPage, setLoadingPage] = useState(false);

  const [runningAction, setRunningAction] = useState<CheckImproveAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CheckImproveResult | null>(null);
  const [savingNote, setSavingNote] = useState(false);
  const [savedSuccess, setSavedSuccess] = useState(false);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setError(null);
    setSavedSuccess(false);

    if (initialTarget?.passage) {
      setSelectedSourceId(initialTarget.sourceId || '');
      setSelectedPageNum(initialTarget.pageNumber || 1);
      setPassage(initialTarget.passage);
    } else if (readySources.length > 0) {
      const first = readySources[0];
      setSelectedSourceId(first.id);
      setSelectedPageNum(first.pages[0]?.pageNumber || 1);
      setPassage('');
    } else {
      setSelectedSourceId('');
      setPassage('');
    }
  }, [open, initialTarget]); // eslint-disable-line react-hooks/exhaustive-deps

  // Load page text when user picks a document/page from dropdown without pre-filled passage
  async function handleSelectSourcePage(srcId: string, pageNum: number) {
    setSelectedSourceId(srcId);
    setSelectedPageNum(pageNum);
    setResult(null);
    setError(null);
    if (!srcId) return;
    setLoadingPage(true);
    try {
      const detail = await fetchPageDetail(srcId, pageNum);
      setPassage(detail.text.slice(0, 2200));
    } catch {
      // keep existing passage
    } finally {
      setLoadingPage(false);
    }
  }

  useEffect(() => {
    if (!open) return;
    if (selectedSourceId && !initialTarget?.passage && !passage) {
      void handleSelectSourcePage(selectedSourceId, selectedPageNum);
    }
  }, [open, selectedSourceId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!open) return null;

  const activeSource = readySources.find((s) => s.id === selectedSourceId);
  const activePage = activeSource?.pages.find((p) => p.pageNumber === selectedPageNum);
  const sourceName = initialTarget?.sourceName || activeSource?.name || 'Selected notes';
  const pageLabel = initialTarget?.pageLabel || activePage?.pageLabel || 'Passage';

  async function handleRun(action: CheckImproveAction) {
    if (!passage.trim() || runningAction) return;
    setRunningAction(action);
    setError(null);
    setSavedSuccess(false);
    try {
      const res = await runCheckAndImprove({
        action,
        passage: passage.trim(),
        sourceId: selectedSourceId || undefined,
        pageNumber: selectedSourceId ? selectedPageNum : undefined,
        sourceName,
        pageLabel,
      });
      setResult(res.result);
      if (res.usage) onUsageUpdate(res.usage);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Request failed. Please try again.');
    } finally {
      setRunningAction(null);
    }
  }

  async function handleSaveStudyNote() {
    if (!result || savingNote) return;
    setSavingNote(true);
    try {
      const lines = [
        `[Study Note from Check & Improve — separate from original file]`,
        `Source: ${result.sourceName} (${result.pageLabel})`,
        ``,
        `Original wording:`,
        `"${result.originalPassage}"`,
        ``,
      ];
      if (result.suggestedText) {
        lines.push(
          result.action === 'simplify' ? 'Simpler explanation:' : 'Improved notes:',
          result.suggestedText,
        );
      }
      if (result.action === 'fact_check') {
        lines.push(
          `Fact-check result: ${result.verdict} (Checked ${new Date(
            result.checkedAt,
          ).toLocaleString()})`,
        );
        if (result.explanation) lines.push(`Explanation: ${result.explanation}`);
        if (result.correctedVersion) {
          lines.push(`Corrected version: ${result.correctedVersion}`);
        }
        if (result.webSources?.length) {
          lines.push(
            '',
            'Sources:',
            ...result.webSources.map((w) => `- ${w.title}: ${w.url}`),
          );
        }
      }

      const titlePrefix =
        result.action === 'fact_check'
          ? 'Fact-check Note'
          : result.action === 'simplify'
            ? 'Simplified Note'
            : 'Improved Note';

      await onSaveAsStudyNote(`${titlePrefix}: ${result.sourceName}`, lines.join('\n'));
      setSavedSuccess(true);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not save study note.');
    } finally {
      setSavingNote(false);
    }
  }

  return (
    <div
      className="nb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Check and improve notes"
      onClick={onClose}
    >
      <div className="nb-modal-card nb-modal-large" onClick={(e) => e.stopPropagation()}>
        <div className="nb-modal-header">
          <div>
            <h3>Check and improve</h3>
            <p className="nb-muted-sm">
              Explicitly rewrite for clarity or check a claim against reliable web sources. Your
              original file stays unchanged.
            </p>
          </div>
          <button
            type="button"
            className="nb-icon-btn"
            onClick={onClose}
            aria-label="Close Check and improve"
          >
            <X size={18} />
          </button>
        </div>

        <div className="nb-modal-scroll">
          {readySources.length > 0 && !initialTarget?.passage && (
            <div className="nb-ci-pickers">
              <label className="nb-field" style={{ flex: 2 }}>
                <span>Document</span>
                <select
                  value={selectedSourceId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    const src = readySources.find((s) => s.id === nextId);
                    void handleSelectSourcePage(nextId, src?.pages[0]?.pageNumber || 1);
                  }}
                >
                  {readySources.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>

              {activeSource && activeSource.pages.length > 0 && (
                <label className="nb-field" style={{ flex: 1 }}>
                  <span>Page / Section</span>
                  <select
                    value={selectedPageNum}
                    onChange={(e) =>
                      void handleSelectSourcePage(selectedSourceId, Number(e.target.value))
                    }
                  >
                    {activeSource.pages.map((p) => (
                      <option key={p.pageNumber} value={p.pageNumber}>
                        {p.pageLabel}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}

          <label className="nb-field">
            <span>
              Passage to check or improve ({sourceName} · {pageLabel})
            </span>
            <textarea
              rows={4}
              value={passage}
              onChange={(e) => setPassage(e.target.value)}
              placeholder={
                loadingPage
                  ? 'Loading page text…'
                  : 'Select a document above or paste a claim/passage from your notes…'
              }
            />
          </label>

          <div className="nb-ci-actions">
            <button
              type="button"
              className="nb-btn nb-btn-soft"
              disabled={!passage.trim() || Boolean(runningAction)}
              onClick={() => handleRun('simplify')}
            >
              {runningAction === 'simplify' ? (
                <Loader2 size={15} className="nb-spin" />
              ) : (
                <Sparkles size={15} />
              )}
              <span>Make this easier to understand</span>
            </button>

            <button
              type="button"
              className="nb-btn nb-btn-soft"
              disabled={!passage.trim() || Boolean(runningAction)}
              onClick={() => handleRun('improve')}
            >
              {runningAction === 'improve' ? (
                <Loader2 size={15} className="nb-spin" />
              ) : (
                <Wand2 size={15} />
              )}
              <span>Improve these notes</span>
            </button>

            <button
              type="button"
              className="nb-btn nb-btn-primary"
              disabled={!passage.trim() || Boolean(runningAction)}
              onClick={() => handleRun('fact_check')}
            >
              {runningAction === 'fact_check' ? (
                <Loader2 size={15} className="nb-spin" />
              ) : (
                <SearchCheck size={15} />
              )}
              <span>Check if this is correct</span>
            </button>
          </div>

          {error && (
            <div className="nb-inline-alert is-error" role="alert">
              {error}
            </div>
          )}

          {result && (
            <div className="nb-ci-results">
              {/* 1. Always show exact original wording first */}
              <div className="nb-ci-card is-original">
                <div className="nb-ci-card-label">
                  Exact wording in {result.sourceName} · {result.pageLabel} (Original unchanged)
                </div>
                <blockquote className="nb-quoted-passage">
                  “{result.originalPassage}”
                </blockquote>
              </div>

              {/* 2A. Simplify / Improve output */}
              {(result.action === 'simplify' || result.action === 'improve') && (
                <div className="nb-ci-card is-suggestion">
                  <div className="nb-ci-card-label">
                    {result.action === 'simplify'
                      ? 'Simpler wording (same meaning, no new facts)'
                      : 'Improved clarity & structure (same meaning, no new facts)'}
                    {result.isDemo ? ' · Demo Mode' : ''}
                  </div>
                  <div className="nb-msg-text">{result.suggestedText}</div>
                </div>
              )}

              {/* 2B. Fact-check output */}
              {result.action === 'fact_check' && result.verdict && (
                <div className="nb-ci-card is-factcheck">
                  <div className="nb-ci-fact-head">
                    <VerdictBadge verdict={result.verdict} />
                    <span className="nb-muted-sm">
                      Checked on {new Date(result.checkedAt).toLocaleString()}
                    </span>
                  </div>

                  {result.explanation && (
                    <p className="nb-ci-explain">{result.explanation}</p>
                  )}

                  {result.correctedVersion && (
                    <div className="nb-ci-corrected">
                      <strong>Supported correction:</strong> {result.correctedVersion}
                    </div>
                  )}

                  {result.webSources && result.webSources.length > 0 && (
                    <div className="nb-ci-sources">
                      <div className="nb-ci-card-label">Reliable sources checked</div>
                      <ul>
                        {result.webSources.map((src, i) => (
                          <li key={i}>
                            <a href={src.url} target="_blank" rel="noreferrer">
                              <span>{src.title}</span>
                              <ExternalLink size={12} />
                            </a>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
              )}

              <div className="nb-ci-save-row">
                <button
                  type="button"
                  className="nb-btn nb-btn-soft"
                  disabled={savingNote || savedSuccess}
                  onClick={handleSaveStudyNote}
                >
                  <BookmarkPlus size={15} />
                  <span>
                    {savedSuccess
                      ? 'Saved as separate Study Note'
                      : savingNote
                        ? 'Saving…'
                        : 'Save to separate Study Note'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
