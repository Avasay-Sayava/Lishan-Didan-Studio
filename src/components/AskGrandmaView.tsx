import { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart3, Check, ChevronDown, ChevronUp, Mic, Play, RefreshCw, Sparkles, Square, X } from 'lucide-react';
import type { Attestation, CoverageReport, ElicitationItem, SpeakerProfile } from '../../shared/types';
import { api } from '../lib/api';
import { useAudioCuts } from '../lib/audioCutContext';
import type { EntityIndex } from '../lib/entityResolver';
import { EntityRefLink } from './EntityRefLink';
import { ToggleFilterButton, WindowSearchInput } from './FilterToolbar';

interface AskGrandmaViewProps {
  speakers: SpeakerProfile[];
  coverage: CoverageReport | null;
  resolver: EntityIndex;
  aiEnabled?: boolean;
  onAttestationSaved: (att: Attestation) => void;
  onJumpToTranscript: (recordingId: string, segmentId?: string, startSec?: number) => void;
  onOpenEntry: (type: 'word' | 'root', id: string) => void;
  onRefreshBootstrap: () => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function AskGrandmaView({
  speakers,
  coverage,
  resolver,
  aiEnabled = true,
  onAttestationSaved,
  onJumpToTranscript,
  onOpenEntry,
  onRefreshBootstrap,
  onNotify,
}: AskGrandmaViewProps) {
  const { activePlayback, playAttestation, playSlice, stopPlayback, getBestCutForEntry } = useAudioCuts();
  const [items, setItems] = useState<ElicitationItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [category, setCategory] = useState<'all' | ElicitationItem['category']>('all');
  const [search, setSearch] = useState('');
  const [speakerName, setSpeakerName] = useState<string>(() => speakers[0]?.name || 'Elder Consultant');
  const [showCoverage, setShowCoverage] = useState(true);
  const [selectedDomainId, setSelectedDomainId] = useState<string | null>(null);

  // Sync default speaker when speakers registry hydrates
  useEffect(() => {
    if (speakers.length > 0 && (speakerName === 'Elder Consultant' || !speakerName)) {
      const elder = speakers.find((s) => /elder|grandma|primary/i.test(s.role || s.name)) || speakers[0];
      setSpeakerName(elder.name);
    }
  }, [speakers]);

  // Phone/Desktop Mic Recorder state
  const [recordingForId, setRecordingForId] = useState<string | null>(null);
  const [recordSeconds, setRecordSeconds] = useState(0);
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [quickWordById, setQuickWordById] = useState<Record<string, string>>({});

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);

  const loadQueue = async () => {
    setLoading(true);
    try {
      const res = await api.elicitation();
      setItems(res.items);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Failed to load elicitation queue', 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadQueue();
  }, []);

  const selectedDomain = useMemo(
    () => coverage?.domains.find((d) => d.id === selectedDomainId) || null,
    [coverage, selectedDomainId],
  );

  const filtered = useMemo(() => {
    let base = category === 'all' ? items : items.filter((i) => i.category === category);
    if (selectedDomain) {
      const domNameLower = selectedDomain.name.toLowerCase();
      const missingTerms = new Set(selectedDomain.missingConcepts.map((m) => m.en.toLowerCase()));
      const matching = base.filter(
        (i) =>
          (i.domain && domNameLower.includes(i.domain.toLowerCase())) ||
          Array.from(missingTerms).some((t) => i.title.toLowerCase().includes(t)),
      );
      if (matching.length > 0) base = matching;
    }
    const q = search.trim().toLowerCase();
    if (q) {
      base = base.filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.promptEn.toLowerCase().includes(q) ||
          i.promptHe.includes(q) ||
          (i.domain || '').toLowerCase().includes(q) ||
          (i.contextLd || '').toLowerCase().includes(q) ||
          (i.targetSlot?.surface || '').toLowerCase().includes(q) ||
          (i.entryId || '').toLowerCase().includes(q),
      );
    }
    return base;
  }, [items, category, selectedDomain, search]);

  const counts = useMemo(() => {
    const map: Record<string, number> = { all: items.length };
    for (const i of items) map[i.category] = (map[i.category] || 0) + 1;
    return map;
  }, [items]);

  const startRecording = async (item: ElicitationItem) => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported('audio/webm;codecs=opus')
        ? 'audio/webm;codecs=opus'
        : 'audio/webm';
      const mr = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      const startedAt = Date.now();

      mr.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      mr.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timerRef.current) window.clearInterval(timerRef.current);
        const durSec = Math.max(0.5, Number(((Date.now() - startedAt) / 1000).toFixed(1)));
        const blob = new Blob(chunksRef.current, { type: mimeType });
        setRecordingForId(null);
        setRecordSeconds(0);
        setUploadingId(item.id);

        try {
          const safeSlug = (item.targetSlot?.surface || item.entryId || 'elicitation').replace(/[^a-zA-Z0-9_-]/g, '_');
          const uploaded = await api.uploadAudio(blob, `${safeSlug}.webm`);

          const recId = `elic_${Date.now()}`;
          let ldText = quickWordById[item.id] || item.targetSlot?.surface || '';
          let enText = '';
          let heText = '';
          if (aiEnabled) {
            try {
              const tr = await api.aiTranscribe({
                file: blob,
                filename: `${safeSlug}.webm`,
                provider: 'gemini',
              });
              if (tr.ld) ldText = tr.ld;
              if (tr.en) enText = tr.en;
              if (tr.he) heText = tr.he;
            } catch {
              // Keep raw recording even if AI transcription is unavailable
            }
          }

          await api.createTranscript({
            id: recId,
            title: `${speakerName} — ${item.title}`,
            source: 'grandma_elicitation',
            speaker: speakerName,
            audio_url: uploaded.audioUrl,
            local_filename: uploaded.filename,
            duration: durSec,
            segments: [
              {
                id: `${recId}_00`,
                start: 0,
                end: durSec,
                sender: speakerName,
                ld: ldText || '[recorded audio]',
                en: enText || item.promptEn,
                he: heText || item.promptHe,
              },
            ],
          });

          if (item.targetSlot) {
            const { attestation } = await api.saveAttestation({
              target: item.targetSlot,
              recordingId: recId,
              segmentId: `${recId}_00`,
              audioUrl: uploaded.audioUrl,
              audioFilename: uploaded.filename,
              startSec: 0,
              endSec: durSec,
              speaker: speakerName,
              subdialect: 'Naghada (Naqadeh / Solduz)',
              contextLd: ldText,
              contextHe: heText || item.promptHe,
              contextEn: enText || item.promptEn,
              verified: true,
            });
            onAttestationSaved(attestation);
          }

          await api.dismissFlag(item.id, 'elicitation');
          setItems((prev) => prev.filter((x) => x.id !== item.id));
          onRefreshBootstrap();
          onNotify(`Recorded & linked ${durSec}s audio cut from ${speakerName}`);
        } catch (err) {
          onNotify(err instanceof Error ? err.message : 'Could not save recording', 'error');
        } finally {
          setUploadingId(null);
        }
      };

      mediaRecorderRef.current = mr;
      mr.start();
      setRecordingForId(item.id);
      setRecordSeconds(0);
      timerRef.current = window.setInterval(() => setRecordSeconds((s) => s + 1), 1000);
    } catch {
      onNotify('Microphone access denied or unavailable in this browser.', 'error');
    }
  };

  const stopRecording = () => {
    mediaRecorderRef.current?.stop();
  };

  const handleStageAnswer = async (item: ElicitationItem) => {
    const val = (quickWordById[item.id] || '').trim();
    if (!val) return;
    try {
      await api.saveStaging({
        word: val,
        entryType: 'word',
        meaning_en: item.domain ? item.title.replace('Missing concept: ', '') : undefined,
        meaning_he: item.promptHe,
        source: 'elicitation',
        sourceMeta: speakerName,
        context: [item.promptHe],
        status: 'pending',
      });
      await api.dismissFlag(item.id, 'elicitation');
      setItems((prev) => prev.filter((x) => x.id !== item.id));
      onRefreshBootstrap();
      onNotify(`Captured "${val}" to Staging`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Save failed', 'error');
    }
  };

  const handleStageMissingConcept = async (concept: { en: string; he: string }, domainName: string) => {
    try {
      await api.saveStaging({
        word: `[ask: ${concept.en}]`,
        entryType: 'word',
        meaning_en: concept.en,
        meaning_he: concept.he,
        source: 'elicitation',
        sourceMeta: `${domainName} · ${speakerName}`,
        context: [`SIL/NENA Gap: ${concept.en} (${concept.he})`],
        status: 'pending',
      });
      onRefreshBootstrap();
      onNotify(`Queued "${concept.en}" (${concept.he}) in Staging`);
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Queue failed', 'error');
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-[#F6F5F0] dark:bg-[#111315] overflow-hidden">
      {/* Compact Session Header */}
      <div className="px-4 py-2.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex flex-wrap items-center justify-between gap-2 shrink-0">
        <div>
          <h2 className="text-sm font-semibold text-[#171614] dark:text-white">
            Ask Grandma — Naghada Fieldwork & Preservation Queue
          </h2>
          <p className="text-xs text-[#6C6960] dark:text-[#8E959E]">
            SIL Rapid Word Collection (RWC 1–9), NENA diagnostic shibboleths, [?] uncertainties, and 0-audio forms.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {speakers.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-[11px] text-[#6C6960] dark:text-[#8E959E] mr-0.5">Speaker:</span>
              {speakers.map((sp) => (
                <ToggleFilterButton
                  key={sp.id}
                  size="sm"
                  active={speakerName === sp.name}
                  onClick={() => setSpeakerName(sp.name)}
                  title={`${sp.name} (${sp.role})`}
                >
                  {sp.name}
                </ToggleFilterButton>
              ))}
            </div>
          ) : (
            <input
              value={speakerName}
              onChange={(e) => setSpeakerName(e.target.value)}
              placeholder="Speaker name"
              className="h-7 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] w-40"
            />
          )}
          <ToggleFilterButton
            size="sm"
            active={showCoverage}
            onClick={() => setShowCoverage((v) => !v)}
          >
            <BarChart3 className="w-3.5 h-3.5 inline mr-1" />
            Coverage
            {showCoverage ? <ChevronUp className="w-3 h-3 inline ml-0.5" /> : <ChevronDown className="w-3 h-3 inline ml-0.5" />}
          </ToggleFilterButton>
          <button
            type="button"
            onClick={() => void loadQueue()}
            className="h-7 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-xs inline-flex items-center gap-1 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" /> Refresh
          </button>
        </div>
      </div>

      {/* SIL RWC 1-9 & NENA Preservation Coverage Tracker */}
      {showCoverage && coverage && (
        <div className="px-4 py-2.5 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#13161A] space-y-2 shrink-0">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-[#171614] dark:text-white">
                SIL RWC & NENA Preservation Coverage
              </span>
              <span className="font-mono text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                {coverage.totalEntries} entries · {coverage.totalAttestedEntries} with audio ({coverage.overallAudioPct}%)
              </span>
            </div>
            {selectedDomain && (
              <button
                type="button"
                onClick={() => setSelectedDomainId(null)}
                className="text-[11px] text-[#0F5C6E] dark:text-[#38BDF8] hover:underline cursor-pointer"
              >
                Clear domain filter ({selectedDomain.code}) ×
              </button>
            )}
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-1.5">
            {coverage.domains.map((dom) => {
              const pct = Math.min(100, Math.round((dom.documentedCount / Math.max(1, dom.targetCount)) * 100));
              const isSelected = selectedDomainId === dom.id;
              return (
                <button
                  key={dom.id}
                  type="button"
                  onClick={() => setSelectedDomainId(isSelected ? null : dom.id)}
                  className={`p-2 rounded border text-left transition-colors cursor-pointer ${
                    isSelected
                      ? 'border-[#0F5C6E] bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/12'
                      : 'border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#16191D] hover:border-[#0F5C6E]/50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-1 font-mono text-[10px]">
                    <span className="font-semibold text-[#0F5C6E] dark:text-[#38BDF8]">{dom.code}</span>
                    <span className="text-[#6C6960] dark:text-[#8E959E]">{dom.audioPct}% 🔊</span>
                  </div>
                  <div className="text-[11px] font-medium truncate mt-0.5" title={dom.name}>
                    {dom.name}
                  </div>
                  <div className="mt-1 h-1.5 w-full rounded-full bg-[#E4E1D8] dark:bg-[#252A30] overflow-hidden">
                    <div
                      className="h-full bg-[#0F5C6E] dark:bg-[#38BDF8]"
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                  <div className="mt-0.5 font-mono text-[9.5px] text-[#6C6960] dark:text-[#8E959E]">
                    {dom.documentedCount}/{dom.targetCount}
                  </div>
                </button>
              );
            })}
          </div>

          {selectedDomain && selectedDomain.missingConcepts.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
              <span className="text-[#6C6960] dark:text-[#8E959E]">
                Missing in {selectedDomain.code} ({selectedDomain.name}):
              </span>
              {selectedDomain.missingConcepts.slice(0, 12).map((mc) => (
                <button
                  key={mc.en}
                  type="button"
                  onClick={() => void handleStageMissingConcept(mc, selectedDomain.name)}
                  title="Click to queue in Staging"
                  className="px-2 py-0.5 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-200 hover:border-[#0F5C6E] cursor-pointer"
                >
                  + {mc.en} <bdi dir="rtl" className="font-hebrew opacity-80">({mc.he})</bdi>
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Search & Category Toggle Filter Strip */}
      <div className="px-4 py-2 border-b border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#13161A] flex flex-wrap items-center gap-2 shrink-0 text-xs">
        <WindowSearchInput
          value={search}
          onChange={setSearch}
          placeholder="Search prompts, words, Hebrew, domains…"
          primaryShortcut={true}
          resultCount={filtered.length}
          className="w-full sm:w-64 shrink-0"
        />
        <div className="flex items-center gap-1.5 overflow-x-auto min-w-0 flex-1">
          {(
            [
              ['all', 'All'],
              ['uncertain_span', '[?] Uncertainties'],
              ['zero_audio', '0-Audio Forms'],
              ['missing_form', 'Missing Plurals'],
              ['missing_base', 'Missing Verb Bases'],
              ['domain_gap', 'Naghada Gaps'],
            ] as const
          ).map(([k, lbl]) => (
            <ToggleFilterButton
              key={k}
              size="sm"
              active={category === k}
              onClick={() => setCategory(k === category && k !== 'all' ? 'all' : k)}
              count={counts[k] || 0}
            >
              {lbl}
            </ToggleFilterButton>
          ))}
          {(search.trim() || category !== 'all' || selectedDomainId) && (
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setCategory('all');
                setSelectedDomainId(null);
              }}
              className="h-7 px-2 text-[11px] font-medium text-[#0F5C6E] dark:text-[#38BDF8] hover:underline whitespace-nowrap shrink-0 cursor-pointer"
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {/* Prompt Cards */}
      <div className="flex-1 overflow-y-auto p-4">
        {loading ? (
          <div className="text-xs text-[#6C6960] py-8 text-center">Building elicitation queue…</div>
        ) : filtered.length === 0 ? (
          <div className="text-xs text-[#6C6960] py-8 text-center">No open prompts in this category.</div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3 max-w-6xl mx-auto">
            {filtered.map((item) => {
              const isRec = recordingForId === item.id;
              const isBusy = uploadingId === item.id;
              const bestCut = item.entryId
                ? getBestCutForEntry(item.entryId, item.targetSlot?.surface)
                : undefined;
              const isCutPlaying = Boolean(bestCut && activePlayback?.attestation.id === bestCut.id);
              const hasBoundedSpan =
                Boolean(item.recordingId) &&
                typeof item.startSec === 'number' &&
                typeof item.endSec === 'number' &&
                item.endSec > item.startSec;
              const spanPlayId = `ask_span_${item.id}`;
              const isSpanPlaying = activePlayback?.attestation.id === spanPlayId;
              return (
                <div
                  key={item.id}
                  className="p-3.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#16191D] flex flex-col justify-between gap-2.5"
                >
                  <div className="space-y-1.5">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[#6C6960] dark:text-[#8E959E]">
                          <span>{item.category.replace('_', ' ')}</span>
                          {item.domain && <span>· {item.domain}</span>}
                          {item.entryId && (
                            <EntityRefLink
                              id={item.entryId}
                              resolver={resolver}
                              compact
                              onJump={(t, id) => onOpenEntry(t, id)}
                            />
                          )}
                        </div>
                        <h3 className="text-sm font-semibold text-[#171614] dark:text-white">{item.title}</h3>
                      </div>
                      <button
                        type="button"
                        title="Dismiss prompt"
                        onClick={async () => {
                          await api.dismissFlag(item.id, 'elicitation');
                          setItems((prev) => prev.filter((x) => x.id !== item.id));
                        }}
                        className="p-1 text-[#8A867C] hover:text-[#171614] dark:hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>

                    <p
                      dir="rtl"
                      className="text-sm font-hebrew font-medium text-[#0F5C6E] dark:text-[#7DD3FC] leading-snug pt-0.5"
                    >
                      {item.promptHe}
                    </p>
                    <p className="text-xs text-[#57544C] dark:text-[#9CA3AF]">{item.promptEn}</p>
                    {item.contextLd && (
                      <p className="text-xs font-mono bg-[#FAF9F5] dark:bg-[#111315] p-2 rounded border border-[#ECEAE2] dark:border-[#232830] line-clamp-2">
                        {item.contextLd}
                      </p>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[#ECEAE2] dark:border-[#22272E]">
                    {isRec ? (
                      <button
                        type="button"
                        onClick={stopRecording}
                        className="h-8 px-3 rounded bg-red-600 hover:bg-red-700 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Square className="w-3 h-3 fill-current" />
                        Stop & Save ({recordSeconds}s)
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={Boolean(recordingForId) || isBusy}
                        onClick={() => void startRecording(item)}
                        className="h-8 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] disabled:opacity-45 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        {isBusy ? <Sparkles className="w-3.5 h-3.5 animate-spin" /> : <Mic className="w-3.5 h-3.5" />}
                        {isBusy ? 'Saving & Transcribing…' : 'Record'}
                      </button>
                    )}

                    {bestCut && (
                      <button
                        type="button"
                        onClick={() => (isCutPlaying ? stopPlayback() : playAttestation(bestCut))}
                        title={`Play saved cut "${bestCut.target.surface}" (${bestCut.startSec.toFixed(2)}s–${bestCut.endSec.toFixed(2)}s)`}
                        className={`h-8 px-2.5 rounded border text-xs inline-flex items-center gap-1 cursor-pointer transition-colors ${
                          isCutPlaying
                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                            : 'border-emerald-500/50 bg-emerald-50 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300'
                        }`}
                      >
                        {isCutPlaying ? (
                          <span className="inline-flex items-end gap-[1.5px] h-3 w-3 shrink-0">
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                          </span>
                        ) : (
                          <Play className="w-3 h-3 fill-current" />
                        )}
                        Play Cut
                      </button>
                    )}

                    {hasBoundedSpan && (
                      <button
                        type="button"
                        onClick={() => {
                          if (isSpanPlaying) {
                            stopPlayback();
                            return;
                          }
                          playSlice({
                            id: spanPlayId,
                            label: item.title,
                            recordingId: item.recordingId!,
                            segmentId: item.segmentId,
                            startSec: item.startSec!,
                            endSec: item.endSec!,
                            entryId: item.entryId,
                            contextLd: item.contextLd,
                          });
                        }}
                        title={`Play precomputed span (${item.startSec!.toFixed(1)}s–${item.endSec!.toFixed(1)}s)`}
                        className={`h-8 px-2.5 rounded border text-xs inline-flex items-center gap-1 cursor-pointer ${
                          isSpanPlaying
                            ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white'
                            : 'border-[#0F5C6E]/45 text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/10'
                        }`}
                      >
                        {isSpanPlaying ? (
                          <span className="inline-flex items-end gap-[1.5px] h-3 w-3 shrink-0">
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
                            <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
                          </span>
                        ) : (
                          <Play className="w-3 h-3 fill-current" />
                        )}
                        Play Span
                      </button>
                    )}

                    {item.recordingId && (
                      <button
                        type="button"
                        onClick={() => onJumpToTranscript(item.recordingId!, item.segmentId, item.startSec)}
                        className="h-8 px-2.5 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Play className="w-3 h-3 fill-current" /> Open Clip
                      </button>
                    )}

                    <div className="flex items-center gap-1 flex-1 min-w-[160px]">
                      <input
                        value={quickWordById[item.id] || ''}
                        onChange={(e) => setQuickWordById((p) => ({ ...p, [item.id]: e.target.value }))}
                        placeholder="Type Naghada answer…"
                        className="h-8 px-2 text-xs rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] flex-1"
                      />
                      <button
                        type="button"
                        disabled={!quickWordById[item.id]?.trim()}
                        onClick={() => void handleStageAnswer(item)}
                        className="h-8 px-2 rounded border border-[#0F5C6E]/40 text-[#0F5C6E] dark:text-[#38BDF8] disabled:opacity-40 cursor-pointer"
                        title="Save quick answer to Staging"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
