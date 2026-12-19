import type {
  LockedSegmentAnchor,
  TranscriptRecording,
  TranscriptSegment,
  VerifiedCalibrationBundle,
  VerifiedCalibrationExample,
} from '../../shared/types';
import { foldVerbSurface } from './grammarEngine';

function normalizeSpeakerKey(name?: string): string {
  return (name || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

function tokenizeFolded(text?: string): string[] {
  if (!text) return [];
  return text
    .split(/[\s,.;:!?()[\]{}"'«»—–]+/)
    .map((t) => foldVerbSurface(t))
    .filter((t) => t.length >= 2);
}

interface IndexedVerifiedSeg {
  recordingId: string;
  recordingTitle: string;
  segment: TranscriptSegment;
  speaker: string;
  speakerKey: string;
  tokens: Set<string>;
  verifiedMs: number;
  secPerChar?: number;
}

let cachedTranscriptsRef: TranscriptRecording[] | null = null;
let cachedIndex: IndexedVerifiedSeg[] = [];

function getVerifiedIndex(transcripts: TranscriptRecording[]): IndexedVerifiedSeg[] {
  if (cachedTranscriptsRef === transcripts) return cachedIndex;

  const entries: IndexedVerifiedSeg[] = [];
  for (const rec of transcripts || []) {
    const recVerified = Boolean(rec.verified);
    const recSpeaker = (rec.speaker || '').trim();
    for (const seg of rec.segments || []) {
      if (!seg.verified && !recVerified) continue;
      const ld = (seg.ld || '').trim();
      if (!ld) continue;

      const speaker = (seg.sender || recSpeaker || 'Unknown').trim();
      const speakerKey = normalizeSpeakerKey(speaker);
      const tokens = new Set(tokenizeFolded(ld));
      const verifiedMs = Date.parse(seg.verifiedAt || rec.verifiedAt || '') || 0;

      let secPerChar: number | undefined;
      if (seg.words && seg.words.length > 0) {
        let totalDur = 0;
        let totalChars = 0;
        for (const w of seg.words) {
          const d = Number(w.end) - Number(w.start);
          const chars = foldVerbSurface(w.word).length;
          if (d > 0.04 && d < 5 && chars >= 1) {
            totalDur += d;
            totalChars += chars;
          }
        }
        if (totalChars >= 6 && totalDur > 0.2) {
          secPerChar = totalDur / totalChars;
        }
      } else if (seg.end > seg.start + 0.15) {
        const chars = foldVerbSurface(ld).length;
        if (chars >= 6) {
          const rate = (seg.end - seg.start) / chars;
          if (rate >= 0.03 && rate <= 0.45) secPerChar = rate;
        }
      }

      entries.push({
        recordingId: rec.id,
        recordingTitle: rec.title || rec.id,
        segment: seg,
        speaker,
        speakerKey,
        tokens,
        verifiedMs,
        secPerChar,
      });
    }
  }

  cachedTranscriptsRef = transcripts;
  cachedIndex = entries;
  return entries;
}

export function invalidateVerifiedCalibrationCache(): void {
  cachedTranscriptsRef = null;
  cachedIndex = [];
}

export function collectVerifiedCalibration(
  transcripts: TranscriptRecording[],
  options?: {
    recordingId?: string;
    speaker?: string;
    targetText?: string;
    targetWord?: string;
    maxExamples?: number;
  },
): VerifiedCalibrationBundle {
  const index = getVerifiedIndex(transcripts);
  const maxExamples = options?.maxExamples ?? 14;
  const targetSpeakerKey = normalizeSpeakerKey(options?.speaker);
  const targetTokens = new Set<string>([
    ...tokenizeFolded(options?.targetText),
    ...tokenizeFolded(options?.targetWord),
  ]);

  const lockedAnchors: LockedSegmentAnchor[] = [];
  const scored: VerifiedCalibrationExample[] = [];
  let sameSpeakerCount = 0;
  let matchingWordCount = 0;
  const sameRecRates: number[] = [];
  const sameSpeakerRates: number[] = [];

  for (const item of index) {
    const isSameRecording = Boolean(options?.recordingId && item.recordingId === options.recordingId);
    const isSameSpeaker = Boolean(targetSpeakerKey && item.speakerKey === targetSpeakerKey);

    if (isSameRecording) {
      lockedAnchors.push({
        segmentId: item.segment.id,
        start: item.segment.start,
        end: item.segment.end,
        ld: item.segment.ld,
        words: item.segment.words,
      });
      if (item.secPerChar) sameRecRates.push(item.secPerChar);
    }

    if (isSameSpeaker) {
      sameSpeakerCount++;
      if (item.secPerChar) sameSpeakerRates.push(item.secPerChar);
    }

    let overlap = 0;
    if (targetTokens.size > 0) {
      for (const tok of targetTokens) {
        if (item.tokens.has(tok)) {
          overlap++;
        } else if (tok.length >= 4) {
          for (const candidate of item.tokens) {
            if (candidate.length >= 4 && (candidate.includes(tok) || tok.includes(candidate))) {
              overlap += 0.5;
              break;
            }
          }
        }
      }
    }
    if (overlap > 0) matchingWordCount++;

    let score = 0;
    let matchReason: VerifiedCalibrationExample['matchReason'] = 'recent_gold';

    if (isSameRecording) {
      score += 200;
      matchReason = 'same_recording';
    }
    if (isSameSpeaker) {
      score += 110;
      if (matchReason === 'recent_gold') matchReason = 'same_speaker';
    }
    if (overlap > 0) {
      score += Math.min(120, overlap * 35);
      if (matchReason === 'recent_gold') matchReason = 'matching_word';
    }
    if (item.segment.words && item.segment.words.length > 0) {
      score += 18;
    }
    if (item.verifiedMs > 0) {
      score += 5;
    }

    scored.push({
      recordingId: item.recordingId,
      recordingTitle: item.recordingTitle,
      segmentId: item.segment.id,
      speaker: item.speaker,
      ld: item.segment.ld,
      en: item.segment.en,
      he: item.segment.he,
      start: item.segment.start,
      end: item.segment.end,
      words: item.segment.words,
      matchReason,
      score,
    });
  }

  lockedAnchors.sort((a, b) => a.start - b.start);
  scored.sort((a, b) => b.score - a.score);

  const rates = sameRecRates.length > 0 ? sameRecRates : sameSpeakerRates;
  let empiricalSecPerChar: number | undefined;
  if (rates.length > 0) {
    const sorted = [...rates].sort((a, b) => a - b);
    empiricalSecPerChar = Number(sorted[Math.floor(sorted.length / 2)].toFixed(4));
  }

  return {
    sameSpeakerCount,
    matchingWordCount,
    lockedAnchorCount: lockedAnchors.length,
    totalVerifiedSegments: index.length,
    empiricalSecPerChar,
    lockedAnchors,
    examples: scored.slice(0, maxExamples),
  };
}

export function formatVerifiedCalibrationForPrompt(bundle: VerifiedCalibrationBundle): string {
  if (!bundle || (bundle.examples.length === 0 && bundle.lockedAnchors.length === 0)) {
    return '';
  }

  const lines: string[] = [];
  lines.push(
    'VERIFIED GOLD-STANDARD FIELDWORK CALIBRATION (manually verified as 100% accurate — prioritize this exact orthography, diacritics, velarization (+), and timing cadence):',
  );

  if (bundle.empiricalSecPerChar) {
    lines.push(
      `- Calibrated speaker speaking rate: ~${(bundle.empiricalSecPerChar * 1000).toFixed(0)} ms/character (${(1 / bundle.empiricalSecPerChar).toFixed(1)} chars/sec).`,
    );
  }

  if (bundle.lockedAnchors.length > 0) {
    lines.push('LOCKED VERIFIED SEGMENTS IN THIS SAME RECORDING (immutable clock anchors — align unverified segments relative to these exact times):');
    for (const anc of bundle.lockedAnchors.slice(0, 16)) {
      const wordSample =
        anc.words && anc.words.length > 0
          ? ` | words: ${anc.words
              .slice(0, 8)
              .map((w) => `"${w.word}"=${w.start.toFixed(2)}–${w.end.toFixed(2)}s`)
              .join(', ')}`
          : '';
      lines.push(`  • [${anc.start.toFixed(2)}s–${anc.end.toFixed(2)}s] ${anc.ld}${wordSample}`);
    }
  }

  const externalExamples = bundle.examples.filter((e) => e.matchReason !== 'same_recording').slice(0, 12);
  if (externalExamples.length > 0) {
    lines.push('STUDIO-WIDE VERIFIED GOLD EXAMPLES (prioritizing same speaker & matching vocabulary):');
    for (const ex of externalExamples) {
      const tag =
        ex.matchReason === 'same_speaker'
          ? `same speaker: ${ex.speaker}`
          : ex.matchReason === 'matching_word'
            ? `matching vocab · ${ex.speaker}`
            : `verified · ${ex.speaker}`;
      const gloss = ex.en || ex.he ? ` (${[ex.en, ex.he].filter(Boolean).join(' / ')})` : '';
      const timing =
        ex.words && ex.words.length > 0
          ? ` | timing: ${ex.words
              .slice(0, 6)
              .map((w) => `${w.word}[${(w.end - w.start).toFixed(2)}s]`)
              .join(' ')}`
          : '';
      lines.push(`  • [${tag}] ${ex.ld}${gloss}${timing}`);
    }
  }

  return lines.join('\n');
}
