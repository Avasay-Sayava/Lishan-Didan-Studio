import type {
  Attestation,
  BaseComparisonItem,
  CfItem,
  CoverageReport,
  DetectorCfGap,
  DetectorDuplicate,
  DetectorReport,
  DetectorRootMatch,
  DetectorSchemaIssue,
  DetectorUnindexedToken,
  ElicitationItem,
  EntryAcademicMeta,
  GrammarSchema,
  IgtGloss,
  RootEntry,
  SpeakerProfile,
  StagingCandidate,
  StagingContextMessage,
  StudioMeta,
  SurfaceMatch,
  TargetSlot,
  TranscriptRecording,
  TranscriptSegment,
  WhatsAppMessage,
  WordEntry,
} from '../../shared/types';
import {
  areStemsPhoneticallyMerged,
  buildVirtualFormsForStem,
  clearGrammarEngineCache,
  createDefaultGrammarSchema,
  detectVerbClassForRoot,
  foldVerbSurface,
  getClassGeneratedBasesForStem,
  normalizeGrammarSchema,
  parseVirtualVerbFormId,
  resolveVirtualVerbFormById,
  ROOT_BASE_TO_TENSE,
  type RootBaseKey,
} from './grammarEngine';
import { invalidateVerifiedCalibrationCache } from './verifiedCalibration';
import {
  assignCanonicalIds,
  dumpCanonicalYaml,
  extractConsonantSkeleton,
  foldForSearch,
  nextId,
  normalizeDeepText,
  normalizeOrthography,
  parseRootsYaml,
  parseWordsYaml,
  sortRootsInPlace,
  sortWordsInPlace,
} from '../../server/yaml';
import { computeCoverageReport } from '../../server/coverage';
import {
  filterByPrivacyTier,
  generateBibTex,
  generateCitationCff,
  generateElanEaf,
  generateLatexSource,
  generateLiftXml,
  generatePreservationBundle,
} from '../../server/exportArchive';
import * as yaml from 'js-yaml';
import { downloadDriveAudioBlob, hashDriveContent, type DrivePullResult, type DriveSyncSnapshot } from './googleDrive';
import { resolveSegmentWordStamps } from './wordStampSync';

const AUDIO_EXT_RE = /\.(opus|ogg|oga|mp3|m4a|mp4a|wav|webm|aac|flac|wma|amr|3gp|3gpp|caf|aiff|aif)$/i;
const WA_MEDIA_ID_RE =
  /((?:PTT|AUD)-\d{8}-WA\d+|AUDIO-\d{4}-\d{2}-\d{2}-\d{2}-\d{2}-\d{2}|WhatsApp Audio \d{4}-\d{2}-\d{2} at \d{1,2}[.:]\d{2}[.:]\d{2})/i;

export function isAudioFilename(name: string): boolean {
  return AUDIO_EXT_RE.test((name || '').trim());
}

/**
 * Detect whether a text/YAML/JSON file contains a Naghada staging queue
 * (supports .yaml, .yml, .json, and .txt exports of staging YAML/JSON).
 */
export function isStagingContent(rawText: string, filename?: string): boolean {
  const lower = (filename || '').toLowerCase();
  const sample = (rawText || '').slice(0, 6000);
  const trimmed = sample.trimStart();
  if (!trimmed) return false;

  // Quick YAML staging signature: list items with kind/status/source_type/raw_line/entry
  const hasYamlStagingShape =
    /^-\s+id:\s/m.test(sample) &&
    (/^\s+entry:\s*$/m.test(sample) ||
      /^\s+kind:\s*(word|root)\b/m.test(sample) ||
      /^\s+raw_line:/m.test(sample) ||
      /^\s+source_type:/m.test(sample) ||
      /^\s+already_in_glossary:/m.test(sample));
  if (hasYamlStagingShape) return true;

  // Named staging/queue/candidate file with YAML or JSON structure (including .txt)
  const nameSuggestsStaging =
    lower.includes('stag') || lower.includes('queue') || lower.includes('candidate');
  if (nameSuggestsStaging) {
    if (trimmed.startsWith('[') || trimmed.startsWith('{') || /^-\s+\w+:/m.test(sample)) {
      return true;
    }
  }

  // JSON array/object staging signature
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    if (
      /"already_in_glossary"|"raw_line"|"source_type"|"entryType"|"staged_words"|"staging"\s*:/.test(
        sample,
      )
    ) {
      return true;
    }
  }

  return false;
}

export function inferAudioMimeType(filename: string, rawType?: string): string {
  const lower = (filename || '').toLowerCase();
  if (lower.endsWith('.opus') || lower.endsWith('.ogg') || lower.endsWith('.oga')) return 'audio/ogg';
  if (lower.endsWith('.mp3')) return 'audio/mpeg';
  if (lower.endsWith('.m4a') || lower.endsWith('.mp4a') || lower.endsWith('.aac')) return 'audio/mp4';
  if (lower.endsWith('.wav')) return 'audio/wav';
  if (lower.endsWith('.webm')) return 'audio/webm';
  if (lower.endsWith('.flac')) return 'audio/flac';
  if (lower.endsWith('.wma')) return 'audio/x-ms-wma';
  if (lower.endsWith('.amr')) return 'audio/amr';
  if (lower.endsWith('.3gp') || lower.endsWith('.3gpp')) return 'audio/3gpp';
  if (lower.endsWith('.caf')) return 'audio/x-caf';
  if (lower.endsWith('.aiff') || lower.endsWith('.aif')) return 'audio/aiff';
  return rawType || 'audio/mpeg';
}

function basenameOf(p: string): string {
  const clean = (p || '').trim().replace(/^local_audio:/i, '').split('?')[0];
  const parts = clean.split(/[\\/]/);
  return (parts[parts.length - 1] || '').trim();
}

function stemOf(name: string): string {
  const base = basenameOf(name);
  return base.replace(/\.[^.]+$/, '');
}

function stripUploadTimestampPrefix(s: string): string {
  return s.replace(/^\d{13}_/, '');
}

function normalizeAudioKey(name: string): string {
  return stripUploadTimestampPrefix(stemOf(name))
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s_.\-()[\]{}'"`~@#$%^&+=,;!]+/g, '')
    .trim();
}

function tokenizeAudioName(name: string): string[] {
  return stripUploadTimestampPrefix(stemOf(name))
    .normalize('NFKC')
    .toLowerCase()
    .split(/[^a-z0-9\u0590-\u05ff\u0600-\u06ff]+/i)
    .filter((tok) => tok.length >= 2 && !/^(rec|audio|clip|file|mp3|wav|m4a|opus|ogg)$/.test(tok));
}

function extractWaMediaToken(text: string): string {
  const m = WA_MEDIA_ID_RE.exec(text || '');
  return m ? m[1].toUpperCase().replace(/\s+/g, '_') : '';
}

export type ChatDateOrder = 'mdy' | 'dmy';

export interface ParsedWhatsAppMeta {
  displayText: string;
  edited: boolean;
  isMediaOmitted: boolean;
  omittedKind?: 'audio' | 'image' | 'video' | 'sticker' | 'gif' | 'document' | 'media';
  isDeleted: boolean;
  isNonAudioAttachment?: boolean;
  nonAudioKind?: 'sticker' | 'image' | 'video' | 'document' | 'file';
  systemNotice?: string;
}

const BIDI_MARKS_RE = /[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
const WA_MSG_LINE_RE =
  /^\[?(\d{1,4}[./-]\d{1,2}[./-]\d{2,4}),?\s+(\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)\]?\s*(?:[-–—]\s*)?([^:]{1,80}):\s*(.*)$/i;
const WA_ATTACH_AUDIO_RE =
  /(?:<\s*attached:\s*([^<>\r\n]+\.(?:opus|ogg|oga|mp3|m4a|mp4a|wav|webm|aac|flac|wma|amr|3gp|3gpp|caf|aiff|aif))\s*>|([^\r\n<>:*?"|]+\.(?:opus|ogg|oga|mp3|m4a|mp4a|wav|webm|aac|flac|wma|amr|3gp|3gpp|caf|aiff|aif))(?:\s*(?:\(file attached\)|\(קובץ מצורף\)))?)/gi;

const WA_NON_AUDIO_ATTACH_LINE_RE =
  /^\s*(?:<\s*attached:\s*([^<>\r\n]+\.(?:webp|jpg|jpeg|png|gif|heic|heif|bmp|svg|mp4|mov|mkv|avi|3g2|pdf|docx?|xlsx?|pptx?|vcf|zip|rar|7z|csv|txt))\s*>|([^\r\n<>:*?"|]+\.(?:webp|jpg|jpeg|png|gif|heic|heif|bmp|svg|mp4|mov|mkv|avi|3g2|pdf|docx?|xlsx?|pptx?|vcf|zip|rar|7z|csv|txt))\s*(?:\(file attached\)|\(קובץ מצורף\))|STK-\d{8}-WA\d+\.[a-z0-9]+(?:\s*(?:\(file attached\)|\(קובץ מצורף\)))?|IMG-\d{8}-WA\d+\.[a-z0-9]+(?:\s*(?:\(file attached\)|\(קובץ מצורף\)))?|VID-\d{8}-WA\d+\.[a-z0-9]+(?:\s*(?:\(file attached\)|\(קובץ מצורף\)))?)\s*$/i;

const WA_NON_AUDIO_ATTACH_INLINE_RE =
  /(?:<\s*attached:\s*[^<>\r\n]+\.(?:webp|jpg|jpeg|png|gif|heic|heif|bmp|svg|mp4|mov|mkv|avi|3g2|pdf|docx?|xlsx?|pptx?|vcf|zip|rar|7z|csv|txt)\s*>|(?:STK|IMG|VID|DOC)-\d{8}-WA\d+\.[a-z0-9]+\s*(?:\(file attached\)|\(קובץ מצורף\))?|\S+\.(?:webp|jpg|jpeg|png|gif|heic|heif|mp4|mov|mkv|avi|pdf|docx?|xlsx?|vcf)\s*(?:\(file attached\)|\(קובץ מצורף\)))/gi;

const WA_EDITED_RE = /\s*(?:<\s*(?:This message was edited|ההודעה הזו נערכה|הודעה זו נערכה)\s*>|\bThis message was edited\b)\s*/gi;
const WA_GENERIC_SYSTEM_TAG_RE =
  /\s*<\s*(?:This message was edited|ההודעה הזו נערכה|הודעה זו נערכה|Media omitted|המדיה לא נכללה|מדיה הושמטה|This message was deleted|You deleted this message|הודעה זו נמחקה|מחקת הודעה זו|attached:[^<>]+)\s*>\s*/gi;
const WA_MEDIA_OMITTED_RE =
  /^\s*(?:<\s*(?:Media omitted|המדיה לא נכללה|מדיה הושמטה)\s*>|(?:image|video|audio|sticker|GIF|document|Contact card)\s+omitted|(?:האודיו|התמונה|הסרטון|מדבקה|מסמך|איש קשר)\s+(?:הושמט|הושמטה|לא נכלל|לא נכללה))\s*$/i;
const WA_MEDIA_OMITTED_INLINE_RE =
  /\s*(?:<\s*(?:Media omitted|המדיה לא נכללה|מדיה הושמטה)\s*>|\b(?:image|video|audio|sticker|GIF|document|Contact card)\s+omitted\b|(?:האודיו|התמונה|הסרטון|מדבקה|מסמך)\s+(?:הושמט|הושמטה))\s*/gi;
const WA_DELETED_RE =
  /^\s*(?:<\s*)?(?:This message was deleted|You deleted this message|הודעה זו נמחקה|מחקת הודעה זו)(?:\s*>)?\.?\s*$/i;
const WA_DELETED_INLINE_RE =
  /(?:<\s*)?(?:This message was deleted|You deleted this message|הודעה זו נמחקה|מחקת הודעה זו)(?:\s*>)?\.?/gi;
const WA_SYSTEM_NOTICE_RE =
  /^\s*(?:Waiting for this message(?:\. This may take a while\.?)?|ממתין להודעה זו\.?|Missed (?:voice|video|group voice|group video) call|שיחה קולית שלא נענתה|שיחת וידאו שלא נענתה|Messages and calls are end-to-end encrypted.*|הודעות ושיחות מוצפנות מקצה לקצה.*|null)\s*$/i;
const WA_ATTACHED_NOISE_RE =
  /(?:<\s*attached:\s*[^>]+>|[^\r\n<>:*?"|]+\.(?:opus|ogg|oga|mp3|m4a|mp4a|wav|webm|aac|flac|wma|amr|3gp|3gpp|caf|aiff|aif)\s*(?:\(file attached\)|\(קובץ מצורף\))?|\(file attached\)|\(קובץ מצורף\))/gi;

function detectNonAudioKind(snippet: string): NonNullable<ParsedWhatsAppMeta['nonAudioKind']> {
  const low = snippet.toLowerCase();
  if (low.includes('stk-') || low.includes('.webp')) return 'sticker';
  if (low.includes('img-') || /\.(jpg|jpeg|png|gif|heic|heif|bmp|svg)\b/.test(low)) return 'image';
  if (low.includes('vid-') || /\.(mp4|mov|mkv|avi|3g2)\b/.test(low)) return 'video';
  if (low.includes('doc-') || /\.(pdf|docx?|xlsx?|pptx?|vcf|zip|rar|7z|csv|txt)\b/.test(low)) return 'document';
  return 'file';
}

export function parseWhatsAppMessageMeta(rawText?: string, hasAudioCard = false): ParsedWhatsAppMeta {
  const cleaned = (rawText || '').replace(BIDI_MARKS_RE, '').trim();
  if (!cleaned) {
    return { displayText: '', edited: false, isMediaOmitted: false, isDeleted: false };
  }

  let edited = false;
  let text = cleaned.replace(WA_EDITED_RE, () => {
    edited = true;
    return '\n';
  }).trim();

  if (WA_DELETED_RE.test(text)) {
    return { displayText: '', edited, isMediaOmitted: false, isDeleted: true };
  }

  let isNonAudioAttachment = false;
  let nonAudioKind: ParsedWhatsAppMeta['nonAudioKind'];

  // Strip sticker & non-audio (file attached) / <attached: ...> lines cleanly
  if (WA_NON_AUDIO_ATTACH_LINE_RE.test(text)) {
    isNonAudioAttachment = true;
    nonAudioKind = detectNonAudioKind(text);
    text = '';
  } else {
    const rawLines = text.split('\n');
    const keptLines: string[] = [];
    for (const ln of rawLines) {
      const trimmedLn = ln.trim();
      if (!trimmedLn) continue;
      if (WA_NON_AUDIO_ATTACH_LINE_RE.test(trimmedLn)) {
        isNonAudioAttachment = true;
        if (!nonAudioKind) nonAudioKind = detectNonAudioKind(trimmedLn);
        continue;
      }
      if (WA_DELETED_RE.test(trimmedLn)) {
        continue;
      }
      keptLines.push(ln);
    }
    text = keptLines.join('\n').trim();
  }

  let isMediaOmitted = false;
  let omittedKind: ParsedWhatsAppMeta['omittedKind'];

  const detectKind = (snippet: string): ParsedWhatsAppMeta['omittedKind'] => {
    const low = snippet.toLowerCase();
    if (low.includes('audio') || snippet.includes('אודיו')) return 'audio';
    if (low.includes('image') || snippet.includes('תמונה')) return 'image';
    if (low.includes('video') || snippet.includes('סרטון')) return 'video';
    if (low.includes('sticker') || snippet.includes('מדבקה')) return 'sticker';
    if (low.includes('gif')) return 'gif';
    if (low.includes('document') || snippet.includes('מסמך')) return 'document';
    return 'media';
  };

  if (text && WA_MEDIA_OMITTED_RE.test(text)) {
    isMediaOmitted = true;
    omittedKind = detectKind(text);
    text = '';
  } else if (text && WA_MEDIA_OMITTED_INLINE_RE.test(text)) {
    WA_MEDIA_OMITTED_INLINE_RE.lastIndex = 0;
    isMediaOmitted = true;
    text = text
      .replace(WA_MEDIA_OMITTED_INLINE_RE, (m) => {
        if (!omittedKind) omittedKind = detectKind(m);
        return '\n';
      })
      .trim();
  }

  if (text && WA_SYSTEM_NOTICE_RE.test(text)) {
    const notice = text.toLowerCase() === 'null' ? 'View-once / omitted media' : text;
    return {
      displayText: '',
      edited,
      isMediaOmitted: isMediaOmitted || text.toLowerCase() === 'null',
      omittedKind: omittedKind || (text.toLowerCase() === 'null' ? 'media' : undefined),
      isDeleted: false,
      isNonAudioAttachment,
      nonAudioKind,
      systemNotice: notice,
    };
  }

  if (hasAudioCard && text) {
    text = text.replace(WA_ATTACHED_NOISE_RE, '').replace(/\n{3,}/g, '\n\n').trim();
  }

  // Strip any remaining WhatsApp angle-bracket system markers like <This message was edited>
  if (text) {
    text = text.replace(WA_GENERIC_SYSTEM_TAG_RE, ' ').replace(/[ \t]{2,}/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  }

  return {
    displayText: text,
    edited,
    isMediaOmitted,
    omittedKind,
    isDeleted: false,
    isNonAudioAttachment: isNonAudioAttachment || undefined,
    nonAudioKind,
  };
}

/**
 * Clean segment context / notes strings (both on import and on display):
 * removes `<This message was edited>`, `<Media omitted>`, generic `<...>` WhatsApp system tags,
 * `Speaker: You deleted this message` stubs, and sticker/non-audio `(file attached)` lines.
 * Returns empty string if no meaningful context remains.
 */
export function sanitizeSegmentContextNotes(raw?: string): string {
  if (!raw || !raw.trim()) return '';
  const noBidi = raw.replace(BIDI_MARKS_RE, '');
  const lines = noBidi.split(/\r?\n/);
  const cleanedLines: string[] = [];

  for (const rawLine of lines) {
    let line = rawLine
      .replace(WA_GENERIC_SYSTEM_TAG_RE, ' ')
      .replace(/<\s*[^<>]{2,64}\s*>/g, (match) => {
        // Strip WhatsApp angle-bracket system notices (e.g. <This message was edited>, <Media omitted>, <attached:...>)
        const inner = match.slice(1, -1).trim();
        if (
          /^(?:this message|you deleted|media|image|video|audio|sticker|attached:|edited|deleted|הודעה|ההודעה|מדיה|המדיה|קובץ)/i.test(
            inner,
          )
        ) {
          return ' ';
        }
        return match;
      })
      .replace(WA_NON_AUDIO_ATTACH_INLINE_RE, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    if (!line) continue;

    // Split inline concatenated "Sender: message" segments if deleted stubs were joined onto one line
    // Check if the entire line is a deleted stub or "Speaker: You deleted this message"
    const speakerMatch = /^([^:]{1,80}):\s*(.*)$/.exec(line);
    if (speakerMatch) {
      const body = speakerMatch[2].trim();
      if (!body || WA_DELETED_RE.test(body) || WA_MEDIA_OMITTED_RE.test(body) || WA_SYSTEM_NOTICE_RE.test(body)) {
        continue;
      }
      // Also strip inline deleted-message phrases if another speaker clause follows
      const strippedBody = body.replace(WA_DELETED_INLINE_RE, '').replace(/\s+/g, ' ').trim();
      if (!strippedBody) continue;
      line = `${speakerMatch[1].trim()}: ${strippedBody}`;
    } else if (WA_DELETED_RE.test(line) || WA_MEDIA_OMITTED_RE.test(line) || WA_SYSTEM_NOTICE_RE.test(line)) {
      continue;
    } else {
      line = line.replace(WA_DELETED_INLINE_RE, '').replace(/\s+/g, ' ').trim();
      if (!line) continue;
    }

    cleanedLines.push(line);
  }

  return cleanedLines.join('\n').trim();
}

export function extractAudioIsoDate(filename?: string): { isoDate: string; seq: number } | null {
  if (!filename) return null;
  const wa = /(?:PTT|AUD)-(\d{4})(\d{2})(\d{2})-WA(\d+)/i.exec(filename);
  if (wa) {
    return { isoDate: `${wa[1]}-${wa[2]}-${wa[3]}`, seq: parseInt(wa[4], 10) || 0 };
  }
  const iosWa = /AUDIO-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})/i.exec(filename);
  if (iosWa) {
    const seq = parseInt(`${iosWa[4]}${iosWa[5]}${iosWa[6]}`, 10) || 0;
    return { isoDate: `${iosWa[1]}-${iosWa[2]}-${iosWa[3]}`, seq };
  }
  const waAt = /WhatsApp Audio (\d{4})-(\d{2})-(\d{2}) at (\d{1,2})[.:](\d{2})[.:](\d{2})/i.exec(filename);
  if (waAt) {
    const seq = parseInt(`${waAt[4].padStart(2, '0')}${waAt[5]}${waAt[6]}`, 10) || 0;
    return { isoDate: `${waAt[1]}-${waAt[2]}-${waAt[3]}`, seq };
  }
  const iso = /(\d{4})[-_.](\d{2})[-_.](\d{2})/.exec(filename);
  if (iso) {
    const y = parseInt(iso[1], 10);
    const mo = parseInt(iso[2], 10);
    const d = parseInt(iso[3], 10);
    if (y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      return { isoDate: `${iso[1]}-${iso[2]}-${iso[3]}`, seq: 0 };
    }
  }
  return null;
}

export function detectChatDateOrder(dates: string[], audioFilenames?: string[]): ChatDateOrder {
  let firstGt12 = 0;
  let secondGt12 = 0;
  const parsedSlash: Array<{ a: number; b: number; y: number }> = [];

  for (const raw of dates) {
    const m = /^(\d{1,4})[./-](\d{1,2})[./-](\d{2,4})/.exec((raw || '').trim());
    if (!m) continue;
    const p1 = parseInt(m[1], 10);
    const p2 = parseInt(m[2], 10);
    const p3 = parseInt(m[3], 10);
    if (p1 >= 1900) continue; // already ISO YYYY-MM-DD
    const y = p3 < 100 ? 2000 + p3 : p3;
    if (p1 > 12 && p2 <= 12) firstGt12++;
    else if (p2 > 12 && p1 <= 12) secondGt12++;
    else if (p1 <= 12 && p2 <= 12 && p1 !== p2) parsedSlash.push({ a: p1, b: p2, y });
  }

  if (secondGt12 > firstGt12) return 'mdy';
  if (firstGt12 > secondGt12) return 'dmy';

  // Tie-breaker: compare ambiguous dates against known WhatsApp audio dates (PTT-YYYYMMDD)
  if (audioFilenames?.length && parsedSlash.length) {
    const audioIsoSet = new Set<string>();
    for (const af of audioFilenames) {
      const info = extractAudioIsoDate(af);
      if (info) audioIsoSet.add(info.isoDate);
    }
    if (audioIsoSet.size > 0) {
      let mdyHits = 0;
      let dmyHits = 0;
      for (const p of parsedSlash) {
        const mdyIso = `${p.y}-${String(p.a).padStart(2, '0')}-${String(p.b).padStart(2, '0')}`;
        const dmyIso = `${p.y}-${String(p.b).padStart(2, '0')}-${String(p.a).padStart(2, '0')}`;
        if (audioIsoSet.has(mdyIso)) mdyHits++;
        if (audioIsoSet.has(dmyIso)) dmyHits++;
      }
      if (mdyHits > dmyHits) return 'mdy';
      if (dmyHits > mdyHits) return 'dmy';
    }
  }

  return 'dmy';
}

export function parseChatIsoDate(
  dateStr?: string,
  order: ChatDateOrder = 'dmy',
): { isoDate: string; month: string; year: number } | null {
  const s = (dateStr || '').trim();
  if (!s) return null;
  const iso = /(\d{4})[-./](\d{1,2})[-./](\d{1,2})/.exec(s);
  if (iso) {
    const y = parseInt(iso[1], 10);
    const mo = parseInt(iso[2], 10);
    const d = parseInt(iso[3], 10);
    if (y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const mm = String(mo).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      return { isoDate: `${y}-${mm}-${dd}`, month: `${y}-${mm}`, year: y };
    }
  }
  const slash = /(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})/.exec(s);
  if (slash) {
    const a = parseInt(slash[1], 10);
    const b = parseInt(slash[2], 10);
    const rawY = parseInt(slash[3], 10);
    const y = rawY < 100 ? 2000 + rawY : rawY;
    let mo: number;
    let d: number;
    if (a > 12 && b <= 12) {
      d = a;
      mo = b;
    } else if (b > 12 && a <= 12) {
      mo = a;
      d = b;
    } else if (order === 'mdy') {
      mo = a;
      d = b;
    } else {
      d = a;
      mo = b;
    }
    if (y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
      const mm = String(mo).padStart(2, '0');
      const dd = String(d).padStart(2, '0');
      return { isoDate: `${y}-${mm}-${dd}`, month: `${y}-${mm}`, year: y };
    }
  }
  return null;
}

function normalizeTimeHHMM(timeStr?: string): string {
  const s = (timeStr || '').trim();
  if (!s) return '';
  const m = /(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?/i.exec(s);
  if (!m) return '';
  let h = parseInt(m[1], 10);
  const min = m[2];
  const ampm = (m[3] || '').toUpperCase();
  if (ampm === 'PM' && h < 12) h += 12;
  if (ampm === 'AM' && h === 12) h = 0;
  return `${String(h).padStart(2, '0')}:${min}`;
}

export function extractMonthKey(filename: string, dateStr?: string, order: ChatDateOrder = 'dmy'): string {
  // 1. WhatsApp PTT/AUD or iOS AUDIO filename
  const audioIso = extractAudioIsoDate(filename);
  if (audioIso) return audioIso.isoDate.slice(0, 7);

  // 2. Full parsed date (respecting detected MDY/DMY order)
  const parsed = parseChatIsoDate(dateStr || '', order);
  if (parsed) return parsed.month;

  // 3. Explicit YYYY-MM in text/date/filename
  const iso = /(\d{4})[-./](\d{1,2})/.exec(dateStr || filename || '');
  if (iso) {
    const y = parseInt(iso[1], 10);
    const mo = parseInt(iso[2], 10);
    if (y >= 2000 && y <= 2099 && mo >= 1 && mo <= 12) {
      return `${y}-${String(mo).padStart(2, '0')}`;
    }
  }

  return 'undated';
}

export function formatMonthTitle(monthKey: string): string {
  return monthKey && monthKey !== 'undated' ? `WhatsApp · ${monthKey}` : 'WhatsApp · Undated';
}

export function isWhatsAppChatText(rawText: string): boolean {
  const sample = (rawText || '').slice(0, 6000).replace(BIDI_MARKS_RE, '');
  const lines = sample.split(/\r?\n/).slice(0, 40);
  let hits = 0;
  for (const ln of lines) {
    if (WA_MSG_LINE_RE.test(ln.trim())) {
      hits++;
      if (hits >= 2) return true;
    }
  }
  return hits >= 1;
}

export function parseWhatsAppChatMessages(rawText: string): WhatsAppMessage[] {
  const lines = (rawText || '').replace(/\r\n/g, '\n').split('\n');
  const rawEntries: Array<{ dateStr: string; timeStr: string; sender: string; body: string }> = [];

  for (const rawLine of lines) {
    const line = rawLine.replace(BIDI_MARKS_RE, '');
    const trimmed = line.trim();
    const m = WA_MSG_LINE_RE.exec(trimmed);
    if (m) {
      rawEntries.push({
        dateStr: m[1],
        timeStr: m[2],
        sender: m[3].trim(),
        body: m[4].trim(),
      });
    } else if (rawEntries.length > 0 && trimmed) {
      rawEntries[rawEntries.length - 1].body += '\n' + trimmed;
    }
  }

  const audioHints: string[] = [];
  for (const e of rawEntries) {
    WA_ATTACH_AUDIO_RE.lastIndex = 0;
    const match = WA_ATTACH_AUDIO_RE.exec(e.body);
    const matchedName = match ? (match[1] || match[2] || '').trim() : '';
    if (matchedName) audioHints.push(basenameOf(matchedName));
  }
  const dateOrder = detectChatDateOrder(
    rawEntries.map((e) => e.dateStr),
    audioHints,
  );

  const parsed: WhatsAppMessage[] = rawEntries.map((e, idx) => {
    const parsedDate = parseChatIsoDate(e.dateStr, dateOrder);
    const parts = e.dateStr.split(/[./-]/).map((n) => parseInt(n, 10));
    let year = parsedDate?.year || 0;
    if (!year) {
      if (parts[0] >= 1900) year = parts[0];
      else if (parts[2] !== undefined) year = parts[2] < 100 ? 2000 + parts[2] : parts[2];
    }
    const month = parsedDate?.month || extractMonthKey('', e.dateStr, dateOrder);
    return {
      id: `wam_${idx + 1}_${e.dateStr.replace(/\D/g, '')}_${e.timeStr.replace(/\D/g, '')}`,
      index: idx,
      date: e.dateStr,
      month,
      year,
      time: e.timeStr,
      sender: e.sender,
      text: e.body,
    };
  });

  for (const msg of parsed) {
    WA_ATTACH_AUDIO_RE.lastIndex = 0;
    const match = WA_ATTACH_AUDIO_RE.exec(msg.text);
    const matchedName = match ? (match[1] || match[2] || '').trim() : '';
    if (matchedName) {
      msg.audioFilename = basenameOf(matchedName);
      if (msg.month === 'undated') {
        msg.month = extractMonthKey(msg.audioFilename, msg.date, dateOrder);
      }
      if (!msg.year) {
        const audioIso = extractAudioIsoDate(msg.audioFilename);
        if (audioIso) msg.year = parseInt(audioIso.isoDate.slice(0, 4), 10);
      }
    }
  }

  return parsed;
}

export function getSegmentAudioCandidates(seg: TranscriptSegment): string[] {
  const raw = seg as TranscriptSegment & { filename?: string; file?: string; audio?: string };
  const out: string[] = [];
  for (const val of [
    seg.local_filename,
    seg.audio_file,
    raw.filename,
    raw.file,
    raw.audio,
    seg.audio_url ? basenameOf(seg.audio_url) : '',
  ]) {
    if (val && typeof val === 'string' && val.trim()) out.push(val.trim());
  }
  if (seg.id && (extractWaMediaToken(seg.id) || isAudioFilename(seg.id))) {
    out.push(seg.id);
  }
  return out;
}

export function getSegmentAudioRef(
  seg: TranscriptSegment,
  rec?: TranscriptRecording,
): { audioUrl?: string; filename?: string; driveFileId?: string; isSegmentOwn: boolean } {
  const raw = seg as TranscriptSegment & { filename?: string; file?: string; audio?: string };
  const segFn =
    seg.local_filename ||
    seg.audio_file ||
    raw.filename ||
    raw.file ||
    raw.audio ||
    (seg.id && (extractWaMediaToken(seg.id) || isAudioFilename(seg.id)) ? seg.id : undefined);
  const segUrl = seg.audio_url || (segFn ? `local_audio:${basenameOf(segFn)}` : undefined);
  if (segFn || seg.audio_url || seg.driveFileId) {
    return {
      audioUrl: segUrl,
      filename: segFn ? basenameOf(segFn) : undefined,
      driveFileId: seg.driveFileId,
      isSegmentOwn: true,
    };
  }
  return {
    audioUrl: rec?.audio_url,
    filename: rec?.local_filename,
    driveFileId: rec?.driveFileId,
    isSegmentOwn: false,
  };
}

export function isMultiClipRecording(rec: TranscriptRecording): boolean {
  if (rec.month) return true;
  if (rec.segments?.some((s) => getSegmentAudioCandidates(s).length > 0)) return true;
  if (rec.source === 'whatsapp' && !rec.local_filename && !rec.audio_url) return true;
  return false;
}

function normalizeBlobForPlayback(file: File | Blob, filename: string): { blob: Blob; mimeType: string } {
  const mimeType = inferAudioMimeType(filename, file.type);
  if (!file.type || (filename.toLowerCase().endsWith('.opus') && file.type !== 'audio/ogg')) {
    return { blob: new Blob([file], { type: mimeType }), mimeType };
  }
  return { blob: file, mimeType };
}

const IDB_NAME = 'naghada_ld_studio_v2';
const IDB_VERSION = 1;
const STORE_WORKSPACE = 'workspace';
const STORE_AUDIO = 'audio_blobs';

export interface LocalAudioRecord {
  filename: string;
  blob: Blob;
  mimeType: string;
  bytes: number;
  driveFileId?: string;
  dirty: boolean;
  updatedAt: string;
}

export interface WorkspaceState {
  words: WordEntry[];
  roots: RootEntry[];
  transcripts: TranscriptRecording[];
  attestations: Attestation[];
  speakers: SpeakerProfile[];
  igt: IgtGloss[];
  entryMeta: EntryAcademicMeta[];
  grammarSchema: GrammarSchema;
  staging: StagingCandidate[];
  dismissed: Array<{ key: string; category: string; created_at: string }>;
  whatsappMessages: WhatsAppMessage[];
  dirtyCount: number;
  lastDriveSyncAt?: string;
  driveFolderId?: string;
  driveFolderUrl?: string;
  driveAudioIndex: Record<string, { fileId: string; name: string; mimeType: string; size: number }>;
  driveFileHashes?: Record<string, string>;
  githubRepo: string;
  githubBranch: string;
}

interface HistorySnapshot {
  action: string;
  words?: WordEntry[];
  roots?: RootEntry[];
  transcripts?: TranscriptRecording[];
  attestations?: Attestation[];
}

function emptyWorkspace(): WorkspaceState {
  return {
    words: [],
    roots: [],
    transcripts: [],
    attestations: [],
    speakers: [],
    igt: [],
    entryMeta: [],
    grammarSchema: createDefaultGrammarSchema(),
    staging: [],
    dismissed: [],
    whatsappMessages: [],
    dirtyCount: 0,
    driveAudioIndex: {},
    driveFileHashes: {},
    githubRepo: '',
    githubBranch: 'main',
  };
}

function getCfId(item: CfItem): string {
  return typeof item === 'string' ? item : item.id;
}

function isCfOneWay(item: CfItem): boolean {
  return typeof item === 'object' && Boolean(item.one_way);
}

function openIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_WORKSPACE)) {
        db.createObjectStore(STORE_WORKSPACE);
      }
      if (!db.objectStoreNames.contains(STORE_AUDIO)) {
        db.createObjectStore(STORE_AUDIO, { keyPath: 'filename' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB unavailable'));
  });
}

async function idbGet<T>(storeName: string, key: string): Promise<T | undefined> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result || []) as T[]);
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAllKeys(storeName: string): Promise<string[]> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAllKeys();
    req.onsuccess = () => resolve(((req.result || []) as IDBValidKey[]).map(String));
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(storeName: string, value: unknown, key?: string): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    if (key !== undefined) tx.objectStore(storeName).put(value, key);
    else tx.objectStore(storeName).put(value);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbPutBatch(storeName: string, values: unknown[]): Promise<void> {
  if (!values.length) return;
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    for (const v of values) store.put(v);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function idbClear(storeName: string): Promise<void> {
  const db = await openIdb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    tx.objectStore(storeName).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

class LocalStudioStore {
  private state: WorkspaceState = emptyWorkspace();
  private loaded = false;
  private undoStack: HistorySnapshot[] = [];
  private redoStack: HistorySnapshot[] = [];
  private audioUrlCache = new Map<string, string>();
  private wordnetAntonyms: Record<string, string[]> = {};
  private antonymsLoaded = false;
  private coverageCache: {
    words: WordEntry[];
    roots: RootEntry[];
    attestations: Attestation[];
    entryMeta: EntryAcademicMeta[];
    report: CoverageReport;
  } | null = null;
  private surfaceIndexCache: {
    words: WordEntry[];
    roots: RootEntry[];
    attestations: Attestation[];
    grammarSchema: GrammarSchema;
    index: Map<string, SurfaceMatch[]>;
  } | null = null;
  private detectorCache: {
    words: WordEntry[];
    roots: RootEntry[];
    transcripts: TranscriptRecording[];
    dismissed: WorkspaceState['dismissed'];
    antonymsLoaded: boolean;
    report: DetectorReport;
  } | null = null;
  private elicitationCache: {
    words: WordEntry[];
    roots: RootEntry[];
    transcripts: TranscriptRecording[];
    attestations: Attestation[];
    dismissed: WorkspaceState['dismissed'];
    items: ElicitationItem[];
  } | null = null;
  private audioKeyIndex: {
    exact: Set<string>;
    lower: Map<string, string>;
    stem: Map<string, string>;
    wa: Map<string, string>;
    readySet: Set<string>;
    driveIndexRef: Record<string, { fileId: string; name: string }>;
  } | null = null;
  private audioBlobCache = new Map<string, LocalAudioRecord>();
  private readonly MAX_AUDIO_BLOB_CACHE = 32;

  private invalidateAudioIndex(clearBlobs = false) {
    this.audioKeyIndex = null;
    if (clearBlobs) this.audioBlobCache.clear();
  }

  private cacheAudioBlob(rec: LocalAudioRecord) {
    this.audioBlobCache.delete(rec.filename);
    this.audioBlobCache.set(rec.filename, rec);
    if (this.audioBlobCache.size > this.MAX_AUDIO_BLOB_CACHE) {
      const oldest = this.audioBlobCache.keys().next().value;
      if (oldest !== undefined) this.audioBlobCache.delete(oldest);
    }
  }

  private async ensureAudioKeyIndex() {
    await this.ensureLoaded();
    const driveIdx = this.state.driveAudioIndex || {};
    if (this.audioKeyIndex && this.audioKeyIndex.driveIndexRef === driveIdx) {
      return this.audioKeyIndex;
    }
    const keys = await idbGetAllKeys(STORE_AUDIO);
    const exact = new Set<string>();
    const lower = new Map<string, string>();
    const stem = new Map<string, string>();
    const wa = new Map<string, string>();
    const readySet = new Set<string>();

    for (const k of keys) {
      exact.add(k);
      const baseLower = basenameOf(k).toLowerCase();
      if (baseLower && !lower.has(baseLower)) lower.set(baseLower, k);
      const norm = normalizeAudioKey(k);
      if (norm && norm.length >= 2 && !stem.has(norm)) stem.set(norm, k);
      const waTok = extractWaMediaToken(k);
      if (waTok && !wa.has(waTok)) wa.set(waTok, k);

      readySet.add(k);
      readySet.add(k.toLowerCase());
      if (norm) readySet.add(`stem:${norm}`);
      if (waTok) readySet.add(`wa:${waTok}`);
    }
    for (const k of Object.keys(driveIdx)) {
      readySet.add(k);
      readySet.add(k.toLowerCase());
      const norm = normalizeAudioKey(k);
      if (norm) readySet.add(`stem:${norm}`);
      const waTok = extractWaMediaToken(k);
      if (waTok) readySet.add(`wa:${waTok}`);
    }

    this.audioKeyIndex = { exact, lower, stem, wa, readySet, driveIndexRef: driveIdx };
    return this.audioKeyIndex;
  }

  async ensureLoaded(): Promise<WorkspaceState> {
    if (this.loaded) return this.state;
    try {
      const saved = await idbGet<WorkspaceState>(STORE_WORKSPACE, 'state');
      if (saved) {
        this.state = {
          ...emptyWorkspace(),
          ...saved,
          grammarSchema: normalizeGrammarSchema(saved.grammarSchema),
          driveAudioIndex: saved.driveAudioIndex || {},
        };
      }
    } catch {
      this.state = emptyWorkspace();
    }
    this.loaded = true;
    // Auto-repair MDY/DMY dates & link <Media omitted> messages to local/Drive voice notes on boot
    if (this.state.whatsappMessages.length > 0) {
      try {
        const storedAudioKeys = await idbGetAllKeys(STORE_AUDIO);
        const changed = this.relinkWhatsAppMessagesToTranscripts(storedAudioKeys);
        if (changed > 0) {
          await this.persist();
        }
      } catch {
        // non-fatal on boot
      }
    }
    return this.state;
  }

  private async persist(): Promise<void> {
    await idbPut(STORE_WORKSPACE, this.state, 'state');
  }

  private pushUndo(action: string, scope: 'all' | 'lexicon' | 'transcripts' = 'all') {
    const snap: HistorySnapshot = { action };
    if (scope === 'all' || scope === 'lexicon') {
      snap.words = structuredClone(this.state.words);
      snap.roots = structuredClone(this.state.roots);
    }
    if (scope === 'all' || scope === 'transcripts') {
      snap.transcripts = structuredClone(this.state.transcripts);
    }
    if (scope === 'all') {
      snap.attestations = structuredClone(this.state.attestations);
    }
    this.undoStack.push(snap);
    if (this.undoStack.length > 35) this.undoStack.shift();
    this.redoStack = [];
  }

  async loadWordnetAntonyms(): Promise<Record<string, string[]>> {
    if (this.antonymsLoaded) return this.wordnetAntonyms;
    try {
      const res = await fetch('/api/wordnet-antonyms');
      if (res.ok) {
        this.wordnetAntonyms = (await res.json()) as Record<string, string[]>;
      }
    } catch {
      // non-fatal
    }
    this.antonymsLoaded = true;
    return this.wordnetAntonyms;
  }

  getState(): WorkspaceState {
    return this.state;
  }

  getMeta(): StudioMeta {
    const pendingStaging = this.state.staging.filter((s) => s.status === 'pending').length;
    return {
      dbEngine: 'Browser IndexedDB (Private Per-Device) + Google Drive Vault',
      dbPath: this.state.driveFolderId ? 'Google Drive · Naghada Lishan Didan Vault' : 'Local Browser Workspace',
      wordCount: this.state.words.length,
      rootCount: this.state.roots.length,
      transcriptCount: this.state.transcripts.length,
      attestationCount: this.state.attestations.length,
      stagingPendingCount: pendingStaging,
      whatsappMessageCount: this.state.whatsappMessages.length,
      canUndo: this.undoStack.length > 0,
      canRedo: this.redoStack.length > 0,
      undoLabel: this.undoStack[this.undoStack.length - 1]?.action,
      github: {
        repo: this.state.githubRepo,
        branch: this.state.githubBranch || 'main',
        tokenConfigured: false,
        dirtyCount: this.state.dirtyCount,
        autoPushEnabled: false,
        lastSyncedAt: this.state.lastDriveSyncAt,
      },
    };
  }

  async undo(): Promise<{ ok: boolean; action?: string; meta: StudioMeta }> {
    await this.ensureLoaded();
    const prev = this.undoStack.pop();
    if (!prev) return { ok: false, meta: this.getMeta() };
    const redoSnap: HistorySnapshot = { action: prev.action };
    if (prev.words !== undefined) {
      redoSnap.words = structuredClone(this.state.words);
      this.state.words = prev.words;
    }
    if (prev.roots !== undefined) {
      redoSnap.roots = structuredClone(this.state.roots);
      this.state.roots = prev.roots;
    }
    if (prev.transcripts !== undefined) {
      redoSnap.transcripts = structuredClone(this.state.transcripts);
      this.state.transcripts = prev.transcripts;
    }
    if (prev.attestations !== undefined) {
      redoSnap.attestations = structuredClone(this.state.attestations);
      this.state.attestations = prev.attestations;
    }
    this.redoStack.push(redoSnap);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, action: prev.action, meta: this.getMeta() };
  }

  async redo(): Promise<{ ok: boolean; action?: string; meta: StudioMeta }> {
    await this.ensureLoaded();
    const next = this.redoStack.pop();
    if (!next) return { ok: false, meta: this.getMeta() };
    const undoSnap: HistorySnapshot = { action: next.action };
    if (next.words !== undefined) {
      undoSnap.words = structuredClone(this.state.words);
      this.state.words = next.words;
    }
    if (next.roots !== undefined) {
      undoSnap.roots = structuredClone(this.state.roots);
      this.state.roots = next.roots;
    }
    if (next.transcripts !== undefined) {
      undoSnap.transcripts = structuredClone(this.state.transcripts);
      this.state.transcripts = next.transcripts;
    }
    if (next.attestations !== undefined) {
      undoSnap.attestations = structuredClone(this.state.attestations);
      this.state.attestations = next.attestations;
    }
    this.undoStack.push(undoSnap);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, action: next.action, meta: this.getMeta() };
  }

  private ensureReciprocalCf(sourceId: string, cfs?: CfItem[]) {
    if (!cfs || cfs.length === 0) return;
    const wordAdds = new Map<string, CfItem>();
    const rootAdds = new Map<string, CfItem>();
    for (const item of cfs) {
      const targetId = getCfId(item);
      if (!targetId || targetId === sourceId || isCfOneWay(item)) continue;
      const relation = typeof item === 'object' ? item.relation : undefined;
      const reciprocal: CfItem = relation ? { id: sourceId, relation } : sourceId;
      if (targetId.startsWith('r')) rootAdds.set(targetId, reciprocal);
      else wordAdds.set(targetId, reciprocal);
    }
    if (wordAdds.size > 0) {
      let changed = false;
      const nextWords = this.state.words.map((w) => {
        const rec = wordAdds.get(w.id);
        if (!rec || (w.cf || []).some((c) => getCfId(c) === sourceId)) return w;
        changed = true;
        return { ...w, cf: [...(w.cf || []), rec] };
      });
      if (changed) this.state.words = nextWords;
    }
    if (rootAdds.size > 0) {
      let changed = false;
      const nextRoots = this.state.roots.map((r) => {
        const rec = rootAdds.get(r.id);
        if (!rec || (r.cf || []).some((c) => getCfId(c) === sourceId)) return r;
        changed = true;
        return { ...r, cf: [...(r.cf || []), rec] };
      });
      if (changed) this.state.roots = nextRoots;
    }
  }

  async saveWord(input: WordEntry): Promise<{ word: WordEntry; meta: StudioMeta }> {
    await this.ensureLoaded();
    const isNew = !input.id || !this.state.words.some((w) => w.id === input.id);
    const id = input.id || nextId(this.state.words, 'w');
    const allM = [...this.state.words, ...this.state.roots];
    const meanings = (input.meanings || []).map((m) => ({
      ...m,
      id: m.id || nextId(allM, 'm'),
    }));
    const entry: WordEntry = normalizeDeepText({
      ...input,
      id,
      word: normalizeOrthography(input.word || '').trim(),
      meanings,
    });
    this.pushUndo(`${isNew ? 'Add' : 'Edit'} word "${entry.word}"`, 'lexicon');
    this.state.words = sortWordsInPlace([
      ...this.state.words.filter((w) => w.id !== id),
      entry,
    ]);
    this.ensureReciprocalCf(id, entry.cf);
    this.state.dirtyCount++;
    await this.persist();
    return { word: entry, meta: this.getMeta() };
  }

  async deleteWord(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    const target = this.state.words.find((w) => w.id === id);
    if (!target) return { ok: false, meta: this.getMeta() };
    this.pushUndo(`Delete word "${target.word}"`, 'lexicon');
    this.state.words = this.state.words
      .filter((w) => w.id !== id)
      .map((w) => (w.cf?.some((c) => getCfId(c) === id) ? { ...w, cf: w.cf.filter((c) => getCfId(c) !== id) } : w));
    if (this.state.roots.some((r) => r.cf?.some((c) => getCfId(c) === id))) {
      this.state.roots = this.state.roots.map((r) =>
        r.cf?.some((c) => getCfId(c) === id) ? { ...r, cf: r.cf.filter((c) => getCfId(c) !== id) } : r,
      );
    }
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async saveRoot(input: RootEntry): Promise<{ root: RootEntry; meta: StudioMeta }> {
    await this.ensureLoaded();
    const isNew = !input.id || !this.state.roots.some((r) => r.id === input.id);
    const id = input.id || nextId(this.state.roots, 'r');
    const allItems = [...this.state.words, ...this.state.roots];
    const normalizedRootStr = normalizeOrthography(input.root || '').trim();
    const stems = (input.stems || []).map((st) => ({
      ...st,
      id: st.id || nextId(this.state.roots, 's'),
      // Never silently auto-assign a verb class — only keep classes explicitly approved by the user
      class: st.class || undefined,
      classAutoDetected: st.class ? st.classAutoDetected : undefined,
      customBases: st.class && st.customBases && st.customBases.length > 0 ? st.customBases : undefined,
      meanings: (st.meanings || []).map((m) => ({
        ...m,
        id: m.id || nextId(allItems, 'm'),
      })),
    }));
    const entry: RootEntry = normalizeDeepText({
      ...input,
      id,
      root: normalizedRootStr,
      stems,
    });
    this.pushUndo(`${isNew ? 'Add' : 'Edit'} root "${entry.root}"`, 'lexicon');
    this.state.roots = sortRootsInPlace([
      ...this.state.roots.filter((r) => r.id !== id),
      entry,
    ]);
    this.ensureReciprocalCf(id, entry.cf);
    this.surfaceIndexCache = null;
    this.state.dirtyCount++;
    await this.persist();
    return { root: entry, meta: this.getMeta() };
  }

  // ---- Editable Grammar Schema & Verb Class Methods ----

  getGrammarSchema(): GrammarSchema {
    return this.state.grammarSchema || createDefaultGrammarSchema();
  }

  async saveGrammarSchema(schema: GrammarSchema): Promise<{ grammarSchema: GrammarSchema; meta: StudioMeta }> {
    await this.ensureLoaded();
    this.state.grammarSchema = normalizeGrammarSchema(schema);
    clearGrammarEngineCache();
    this.surfaceIndexCache = null;
    this.state.dirtyCount++;
    await this.persist();
    return { grammarSchema: this.state.grammarSchema, meta: this.getMeta() };
  }

  async resetGrammarSchema(): Promise<{ grammarSchema: GrammarSchema; meta: StudioMeta }> {
    return this.saveGrammarSchema(createDefaultGrammarSchema());
  }

  previewAutoAssignClasses(overwriteExisting = false): Array<{
    rootId: string;
    rootText: string;
    stemId: string;
    stemLabel: string;
    currentClass?: string;
    detectedClassId: string;
    detectedClassName: string;
    reason: string;
    confidence: number;
    matchedBases: number;
    comparedBases: number;
    baseComparisons: BaseComparisonItem[];
    willChange: boolean;
  }> {
    const schema = this.getGrammarSchema();
    const out: Array<{
      rootId: string;
      rootText: string;
      stemId: string;
      stemLabel: string;
      currentClass?: string;
      detectedClassId: string;
      detectedClassName: string;
      reason: string;
      confidence: number;
      matchedBases: number;
      comparedBases: number;
      baseComparisons: BaseComparisonItem[];
      willChange: boolean;
    }> = [];
    for (const r of this.state.roots) {
      for (const st of r.stems || []) {
        const det = detectVerbClassForRoot(schema, r.root, st.stem || 'I', st.bases);
        const hasValidCurrent = Boolean(st.class && schema.classes[st.class]);
        const willChange = overwriteExisting ? st.class !== det.classId : !hasValidCurrent;
        out.push({
          rootId: r.id,
          rootText: r.root,
          stemId: st.id,
          stemLabel: st.stem || 'I',
          currentClass: st.class,
          detectedClassId: det.classId,
          detectedClassName: det.className,
          reason: det.reason,
          confidence: det.confidence,
          matchedBases: det.matchedBases,
          comparedBases: det.comparedBases,
          baseComparisons: det.baseComparisons,
          willChange,
        });
      }
    }
    return out;
  }

  async autoAssignClassesToRoots(options?: {
    overwriteExisting?: boolean;
    stemOverrides?: Record<string, string>; // `${rootId}:${stemId}` -> classId
    approvedKeys?: string[]; // explicit list of `${rootId}:${stemId}` keys approved by user
  }): Promise<{ updatedStems: number; roots: RootEntry[]; meta: StudioMeta }> {
    await this.ensureLoaded();
    const schema = this.getGrammarSchema();
    const overwrite = Boolean(options?.overwriteExisting);
    const customMap = options?.stemOverrides || {};
    const approvedSet = Array.isArray(options?.approvedKeys) ? new Set(options.approvedKeys) : null;
    let updatedStems = 0;

    if (approvedSet && approvedSet.size === 0) {
      return { updatedStems: 0, roots: this.state.roots, meta: this.getMeta() };
    }

    const applyApprovedClassToStem = (rootText: string, st: RootEntry['stems'][number], targetClassId: string) => {
      const genBases = getClassGeneratedBasesForStem(schema, targetClassId, rootText, st.stem || 'I');
      const nextBases = { ...(st.bases || {}) };
      const nextCustom: RootBaseKey[] = [];
      for (const { baseKey } of ROOT_BASE_TO_TENSE) {
        const existing = (st.bases?.[baseKey] || '').trim();
        const generated = (genBases[baseKey] || '').trim();
        if (existing && generated && foldVerbSurface(existing) !== foldVerbSurface(generated)) {
          // Preserve irregular existing base as unlocked custom override!
          nextBases[baseKey] = existing;
          nextCustom.push(baseKey);
        } else if (generated) {
          nextBases[baseKey] = generated;
        }
      }
      return {
        ...st,
        class: targetClassId,
        classAutoDetected: false,
        bases: nextBases,
        customBases: nextCustom.length > 0 ? nextCustom : undefined,
      };
    };

    this.pushUndo('Approve verb classes for roots', 'lexicon');
    this.state.roots = this.state.roots.map((r) => {
      let changed = false;
      const nextStems = (r.stems || []).map((st) => {
        const key = `${r.id}:${st.id}`;
        if (approvedSet && !approvedSet.has(key)) {
          return st;
        }
        const explicitClass = customMap[key];
        if (explicitClass && schema.classes[explicitClass]) {
          if (st.class !== explicitClass) {
            changed = true;
            updatedStems++;
            return applyApprovedClassToStem(r.root, st, explicitClass);
          }
          return st;
        }
        const hasValidCurrent = Boolean(st.class && schema.classes[st.class]);
        if (!overwrite && hasValidCurrent) return st;
        const det = detectVerbClassForRoot(schema, r.root, st.stem || 'I', st.bases);
        if (st.class !== det.classId) {
          changed = true;
          updatedStems++;
          return applyApprovedClassToStem(r.root, st, det.classId);
        }
        return st;
      });
      return changed ? { ...r, stems: nextStems } : r;
    });

    if (updatedStems > 0) {
      this.surfaceIndexCache = null;
      this.state.dirtyCount++;
      await this.persist();
    }
    return { updatedStems, roots: this.state.roots, meta: this.getMeta() };
  }

  async updateRootStemOverride(
    rootId: string,
    stemId: string,
    slotKey: string,
    surface: string | null,
    syncMergedStems = true,
  ): Promise<{ root: RootEntry; meta: StudioMeta }> {
    await this.ensureLoaded();
    const root = this.state.roots.find((r) => r.id === rootId);
    if (!root) throw new Error(`Root "${rootId}" not found`);
    const targetStem = (root.stems || []).find((s) => s.id === stemId);
    if (!targetStem) throw new Error(`Stem "${stemId}" not found`);

    const schema = this.getGrammarSchema();
    const cleanVal = surface !== null ? normalizeOrthography(surface).trim() : null;
    this.pushUndo(
      cleanVal ? `Edit verb form ${slotKey} on ${root.root}` : `Reset verb form ${slotKey} on ${root.root}`,
      'lexicon',
    );

    const nextRoot: RootEntry = {
      ...root,
      stems: (root.stems || []).map((st) => {
        const isTarget = st.id === stemId;
        const isMergedSibling =
          !isTarget &&
          syncMergedStems &&
          areStemsPhoneticallyMerged(schema, targetStem.stem, st.stem);
        if (!isTarget && !isMergedSibling) return st;
        const nextOverrides = { ...(st.formOverrides || {}) };
        if (cleanVal && cleanVal.length > 0) {
          nextOverrides[slotKey] = cleanVal;
        } else {
          delete nextOverrides[slotKey];
        }
        return {
          ...st,
          formOverrides: Object.keys(nextOverrides).length > 0 ? nextOverrides : undefined,
        };
      }),
    };

    this.state.roots = sortRootsInPlace([
      ...this.state.roots.filter((r) => r.id !== rootId),
      nextRoot,
    ]);
    this.surfaceIndexCache = null;
    this.state.dirtyCount++;
    await this.persist();
    return { root: nextRoot, meta: this.getMeta() };
  }

  // ---- Transcript Verification (Gold-Standard Calibration) ----

  async setSegmentVerified(
    recordingId: string,
    segmentId: string,
    verified: boolean,
  ): Promise<{ transcript: TranscriptRecording; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.transcripts.findIndex((t) => t.id === recordingId);
    if (idx < 0) throw new Error(`Recording "${recordingId}" not found`);
    const now = new Date().toISOString();
    const rec = this.state.transcripts[idx];
    const nextSegs = (rec.segments || []).map((seg) =>
      seg.id === segmentId
        ? { ...seg, verified, verifiedAt: verified ? now : undefined }
        : seg,
    );
    const allVerified = nextSegs.length > 0 && nextSegs.every((s) => Boolean(s.verified));
    const updated: TranscriptRecording = {
      ...rec,
      segments: nextSegs,
      verified: allVerified,
      verifiedAt: allVerified ? rec.verifiedAt || now : undefined,
    };
    this.state.transcripts = this.state.transcripts.map((t, i) => (i === idx ? updated : t));
    invalidateVerifiedCalibrationCache();
    this.state.dirtyCount++;
    await this.persist();
    return { transcript: updated, meta: this.getMeta() };
  }

  async setRecordingVerified(
    recordingId: string,
    verified: boolean,
  ): Promise<{ transcript: TranscriptRecording; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.transcripts.findIndex((t) => t.id === recordingId);
    if (idx < 0) throw new Error(`Recording "${recordingId}" not found`);
    const now = new Date().toISOString();
    const rec = this.state.transcripts[idx];
    const updated: TranscriptRecording = {
      ...rec,
      verified,
      verifiedAt: verified ? now : undefined,
      segments: (rec.segments || []).map((seg) => ({
        ...seg,
        verified,
        verifiedAt: verified ? seg.verifiedAt || now : undefined,
      })),
    };
    this.state.transcripts = this.state.transcripts.map((t, i) => (i === idx ? updated : t));
    invalidateVerifiedCalibrationCache();
    this.state.dirtyCount++;
    await this.persist();
    return { transcript: updated, meta: this.getMeta() };
  }

  async deleteRoot(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    const target = this.state.roots.find((r) => r.id === id);
    if (!target) return { ok: false, meta: this.getMeta() };
    this.pushUndo(`Delete root "${target.root}"`, 'lexicon');
    this.state.roots = this.state.roots
      .filter((r) => r.id !== id)
      .map((r) => (r.cf?.some((c) => getCfId(c) === id) ? { ...r, cf: r.cf.filter((c) => getCfId(c) !== id) } : r));
    if (this.state.words.some((w) => w.cf?.some((c) => getCfId(c) === id))) {
      this.state.words = this.state.words.map((w) =>
        w.cf?.some((c) => getCfId(c) === id) ? { ...w, cf: w.cf.filter((c) => getCfId(c) !== id) } : w,
      );
    }
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async mergeEntries(entryType: 'word' | 'root', keepId: string, dropId: string): Promise<{ merged: WordEntry | RootEntry; meta: StudioMeta }> {
    await this.ensureLoaded();
    if (entryType === 'word') {
      const keep = structuredClone(this.state.words.find((w) => w.id === keepId));
      const drop = this.state.words.find((w) => w.id === dropId);
      if (!keep || !drop) throw new Error('Entry not found for merge');
      this.pushUndo(`Merge ${drop.word} into ${keep.word}`);
      const seenEn = new Set((keep.meanings || []).map((m) => (m.meaning_en || '').toLowerCase()));
      for (const m of drop.meanings || []) {
        if (!seenEn.has((m.meaning_en || '').toLowerCase())) keep.meanings.push(m);
      }
      if (drop.forms) keep.forms = { ...(drop.forms || {}), ...(keep.forms || {}) };
      if (!keep.root && drop.root) keep.root = drop.root;
      if (!keep.from && drop.from) keep.from = drop.from;
      const seenCf = new Set((keep.cf || []).map(getCfId));
      for (const c of drop.cf || []) {
        const cid = getCfId(c);
        if (cid !== keepId && cid !== dropId && !seenCf.has(cid)) {
          keep.cf = [...(keep.cf || []), c];
        }
      }
      this.state.words = sortWordsInPlace([...this.state.words.filter((w) => w.id !== keepId && w.id !== dropId), keep]);
      this.rewriteRefs(dropId, keepId);
      this.state.dirtyCount++;
      await this.persist();
      return { merged: keep, meta: this.getMeta() };
    } else {
      const keep = structuredClone(this.state.roots.find((r) => r.id === keepId));
      const drop = this.state.roots.find((r) => r.id === dropId);
      if (!keep || !drop) throw new Error('Root not found for merge');
      this.pushUndo(`Merge ${drop.root} into ${keep.root}`);
      for (const st of drop.stems || []) {
        if (!keep.stems.some((ks) => ks.stem === st.stem)) keep.stems.push(st);
      }
      this.state.roots = sortRootsInPlace([...this.state.roots.filter((r) => r.id !== keepId && r.id !== dropId), keep]);
      this.rewriteRefs(dropId, keepId);
      this.state.dirtyCount++;
      await this.persist();
      return { merged: keep, meta: this.getMeta() };
    }
  }

  private rewriteRefs(oldId: string, newId: string) {
    const rx = new RegExp(`\\b${oldId}\\b`, 'g');
    let wordsChanged = false;
    const nextWords = this.state.words.map((w) => {
      const rootHit = Boolean(w.root && rx.test(w.root));
      rx.lastIndex = 0;
      const cfHit = Boolean(w.cf?.some((c) => getCfId(c) === oldId));
      if (!rootHit && !cfHit) return w;
      wordsChanged = true;
      return {
        ...w,
        ...(rootHit && w.root ? { root: w.root.replace(rx, newId) } : {}),
        ...(cfHit && w.cf
          ? {
              cf: w.cf
                .map((c) => (getCfId(c) === oldId ? (typeof c === 'string' ? newId : { ...c, id: newId }) : c))
                .filter((c) => getCfId(c) !== w.id),
            }
          : {}),
      };
    });
    if (wordsChanged) this.state.words = nextWords;

    let rootsChanged = false;
    const nextRoots = this.state.roots.map((r) => {
      if (!r.cf?.some((c) => getCfId(c) === oldId)) return r;
      rootsChanged = true;
      return {
        ...r,
        cf: r.cf
          .map((c) => (getCfId(c) === oldId ? (typeof c === 'string' ? newId : { ...c, id: newId }) : c))
          .filter((c) => getCfId(c) !== r.id),
      };
    });
    if (rootsChanged) this.state.roots = nextRoots;

    let attsChanged = false;
    const nextAtts = this.state.attestations.map((a) => {
      if (a.target.entryId !== oldId) return a;
      attsChanged = true;
      return { ...a, target: { ...a.target, entryId: newId } };
    });
    if (attsChanged) this.state.attestations = nextAtts;
  }

  private computeSpeakerInitials(name: string): string {
    const base = name.replace(/\([^)]*\)/g, ' ').trim();
    const parts = base
      .split(/[\s\-/&+]+/)
      .map((p) => p.replace(/^[^\p{L}\p{N}]+/u, ''))
      .filter(Boolean);
    const chars = parts.map((p) => Array.from(p)[0] || '').join('');
    return (chars ? chars.toUpperCase().slice(0, 3) : 'SPK');
  }

  private normalizeSpeakerKey(name: string): string {
    return name
      .replace(/\([^)]*\)/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  private parseRawSpeakerLabel(raw: string): Array<{ name: string; note?: string }> {
    const pieces = raw
      .split(/\s*(?:&|\+|,\s*and\s+|\band\b)\s*/i)
      .map((s) => s.trim())
      .filter(Boolean);
    const out: Array<{ name: string; note?: string }> = [];
    for (const piece of pieces) {
      const notes: string[] = [];
      const cleaned = piece
        .replace(/\(([^)]+)\)/g, (_m, inner: string) => {
          const trimmed = inner.trim();
          if (trimmed) notes.push(trimmed);
          return ' ';
        })
        .replace(/\s+/g, ' ')
        .trim();
      if (!cleaned || cleaned.toLowerCase() === 'unknown') continue;
      out.push({ name: cleaned, note: notes.length ? notes.join('; ') : undefined });
    }
    return out;
  }

  private syncSpeakersFromCorpus() {
    // Auto-repair malformed punctuation initials (e.g. "MB(" -> "MB") on existing records
    for (const sp of this.state.speakers) {
      if (!sp.initials || /[()[\]{}&/\\,.:;]/.test(sp.initials)) {
        sp.initials = this.computeSpeakerInitials(sp.name);
      }
    }

    const existing = new Set(this.state.speakers.map((s) => this.normalizeSpeakerKey(s.name)));
    const rawNames = new Set<string>();
    for (const tr of this.state.transcripts) {
      if (tr.speaker?.trim()) rawNames.add(tr.speaker.trim());
      for (const seg of tr.segments || []) {
        if (seg.sender?.trim()) rawNames.add(seg.sender.trim());
      }
    }
    for (const att of this.state.attestations) {
      if (att.speaker?.trim()) rawNames.add(att.speaker.trim());
    }

    const now = new Date().toISOString();
    for (const raw of rawNames) {
      for (const parsed of this.parseRawSpeakerLabel(raw)) {
        const key = this.normalizeSpeakerKey(parsed.name);
        if (!key || existing.has(key)) continue;
        const slug = parsed.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        const initials = this.computeSpeakerInitials(parsed.name);
        const isOriginCheck = Boolean(parsed.note && /origin|kirkuk|baghdad|urmia|salmas|miandoab|tehran|israel/i.test(parsed.note));
        this.state.speakers.push({
          id: `spk_${slug || Math.random().toString(36).slice(2, 7)}`,
          name: parsed.name,
          initials,
          role: /grandma|סבתא|נני|nani/i.test(parsed.name) ? 'Elder / Primary Consultant' : 'Community Speaker',
          originPlace: isOriginCheck ? parsed.note! : 'Naghada (Naqadeh / Solduz)',
          notes: parsed.note && !isOriginCheck ? parsed.note : undefined,
          consentStatus: 'family_archive_only',
          accessTier: 'family_private',
          updatedAt: now,
        });
        existing.add(key);
      }
    }
  }

  async cleanAndDedupeSpeakers(): Promise<{ beforeCount: number; afterCount: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const beforeCount = this.state.speakers.length;
    const now = new Date().toISOString();
    const merged = new Map<string, SpeakerProfile>();

    const upsertParsed = (sp: SpeakerProfile, name: string, extractedNote?: string) => {
      const key = this.normalizeSpeakerKey(name);
      if (!key) return;
      const cleanInitials =
        sp.initials && !/[()[\]{}&/\\,.:;]/.test(sp.initials) && sp.name.trim() === name && sp.initials.length >= 2
          ? sp.initials.trim()
          : this.computeSpeakerInitials(name);
      const existing = merged.get(key);
      const isOriginHint = Boolean(
        extractedNote && /origin|kirkuk|baghdad|urmia|salmas|miandoab|tehran|israel|mahabad/i.test(extractedNote),
      );
      const derivedOrigin =
        sp.originPlace && sp.originPlace !== 'Naghada (Naqadeh / Solduz)'
          ? sp.originPlace
          : isOriginHint
            ? extractedNote!
            : sp.originPlace || 'Naghada (Naqadeh / Solduz)';
      const combinedNotes = [existing?.notes, sp.notes, extractedNote && !isOriginHint ? extractedNote : '']
        .map((s) => (s || '').trim())
        .filter((s, idx, arr) => Boolean(s) && arr.indexOf(s) === idx)
        .join(' · ') || undefined;

      if (!existing) {
        const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');
        merged.set(key, {
          ...sp,
          id: sp.name.trim() === name ? sp.id : `spk_${slug || Math.random().toString(36).slice(2, 7)}`,
          name,
          initials: cleanInitials,
          role:
            sp.role && sp.role !== 'Community Speaker'
              ? sp.role
              : /grandma|סבתא|נני|nani/i.test(name)
                ? 'Elder / Primary Consultant'
                : 'Community Speaker',
          originPlace: derivedOrigin,
          notes: combinedNotes,
          updatedAt: now,
        });
      } else {
        merged.set(key, {
          ...existing,
          initials:
            existing.initials && !/[()[\]{}&/\\,.:;]/.test(existing.initials) && existing.initials.length >= 2
              ? existing.initials
              : cleanInitials,
          role: existing.role !== 'Community Speaker' ? existing.role : sp.role || existing.role,
          birthYear: existing.birthYear || sp.birthYear,
          originPlace:
            existing.originPlace !== 'Naghada (Naqadeh / Solduz)' ? existing.originPlace : derivedOrigin,
          dialectNotes: existing.dialectNotes || sp.dialectNotes,
          notes: combinedNotes,
          updatedAt: now,
        });
      }
    };

    for (const sp of this.state.speakers) {
      const parsedList = this.parseRawSpeakerLabel(sp.name);
      if (parsedList.length === 0) continue;
      for (const parsed of parsedList) {
        upsertParsed(sp, parsed.name, parsed.note);
      }
    }

    this.state.speakers = Array.from(merged.values()).sort((a, b) => a.name.localeCompare(b.name));
    this.state.dirtyCount++;
    await this.persist();
    return { beforeCount, afterCount: this.state.speakers.length, meta: this.getMeta() };
  }

  async saveSpeaker(profile: Partial<SpeakerProfile> & { name: string }): Promise<{ speaker: SpeakerProfile; meta: StudioMeta }> {
    await this.ensureLoaded();
    const now = new Date().toISOString();
    const cleanName = profile.name.trim();
    const id =
      profile.id ||
      `spk_${cleanName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || Date.now()}`;
    const rawInitials = (profile.initials || '').trim();
    const initials =
      rawInitials && !/[()[\]{}&/\\,.:;]/.test(rawInitials)
        ? rawInitials
        : this.computeSpeakerInitials(cleanName);
    const record: SpeakerProfile = normalizeDeepText({
      id,
      name: cleanName,
      initials,
      role: (profile.role || '').trim() || 'Community Speaker',
      birthYear: (profile.birthYear || '').trim() || undefined,
      originPlace: (profile.originPlace || '').trim() || 'Naghada (Naqadeh / Solduz)',
      dialectNotes: (profile.dialectNotes || '').trim() || undefined,
      consentStatus: profile.consentStatus || 'family_archive_only',
      accessTier: profile.accessTier || 'family_private',
      notes: (profile.notes || '').trim() || undefined,
      updatedAt: now,
    });
    this.state.speakers = [...this.state.speakers.filter((s) => s.id !== id), record].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    this.state.dirtyCount++;
    await this.persist();
    return { speaker: record, meta: this.getMeta() };
  }

  async deleteSpeaker(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    this.state.speakers = this.state.speakers.filter((s) => s.id !== id);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async saveIgt(
    recordingId: string,
    segmentId: string,
    payload: Partial<IgtGloss>,
  ): Promise<{ igt: IgtGloss; meta: StudioMeta }> {
    await this.ensureLoaded();
    const id = `${recordingId}::${segmentId}`;
    const record: IgtGloss = normalizeDeepText({
      id,
      recordingId,
      segmentId,
      tokens: Array.isArray(payload.tokens) ? payload.tokens : [],
      freeEn: payload.freeEn || '',
      freeHe: payload.freeHe || '',
      verified: Boolean(payload.verified),
      provider: payload.provider,
      updatedAt: new Date().toISOString(),
    });
    this.state.igt = [...this.state.igt.filter((g) => g.id !== id), record];
    this.state.dirtyCount++;
    await this.persist();
    return { igt: record, meta: this.getMeta() };
  }

  async deleteIgt(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    this.state.igt = this.state.igt.filter((g) => g.id !== id);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async saveEntryMeta(
    entryId: string,
    payload: Partial<EntryAcademicMeta>,
  ): Promise<{ entryMeta: EntryAcademicMeta; meta: StudioMeta }> {
    await this.ensureLoaded();
    const record: EntryAcademicMeta = normalizeDeepText({
      entryId,
      ipaOverride: payload.ipaOverride || undefined,
      dialectTags: Array.isArray(payload.dialectTags) ? payload.dialectTags : [],
      etymologyStratum: payload.etymologyStratum,
      semanticDomains: Array.isArray(payload.semanticDomains) ? payload.semanticDomains : [],
      comparativeUrmia: payload.comparativeUrmia || undefined,
      academicNote: payload.academicNote || undefined,
      updatedAt: new Date().toISOString(),
    });
    this.state.entryMeta = [...this.state.entryMeta.filter((m) => m.entryId !== entryId), record];
    this.state.dirtyCount++;
    await this.persist();
    return { entryMeta: record, meta: this.getMeta() };
  }

  async saveTranscript(rec: TranscriptRecording): Promise<{ transcript: TranscriptRecording; meta: StudioMeta }> {
    await this.ensureLoaded();
    const record: TranscriptRecording = normalizeDeepText({
      ...rec,
      id: rec.id || `rec_${Date.now()}`,
    });
    const idx = this.state.transcripts.findIndex((t) => t.id === record.id);
    if (idx >= 0) {
      this.state.transcripts = this.state.transcripts.map((t, i) => (i === idx ? record : t));
    } else {
      this.pushUndo(`Add recording "${record.title || record.id}"`, 'transcripts');
      this.state.transcripts = [record, ...this.state.transcripts];
    }
    this.syncSpeakersFromCorpus();
    this.state.dirtyCount++;
    await this.persist();
    return { transcript: record, meta: this.getMeta() };
  }

  async renameTranscript(
    id: string,
    patch: { title?: string; speaker?: string; notes?: string; month?: string },
  ): Promise<{ transcript: TranscriptRecording; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.transcripts.findIndex((t) => t.id === id);
    if (idx < 0) throw new Error(`Recording "${id}" not found`);
    const existing = this.state.transcripts[idx];
    this.pushUndo(`Rename "${existing.title}"`, 'transcripts');
    const updated: TranscriptRecording = normalizeDeepText({
      ...existing,
      title: patch.title !== undefined ? patch.title.trim() || existing.title : existing.title,
      speaker: patch.speaker !== undefined ? patch.speaker.trim() || undefined : existing.speaker,
      notes: patch.notes !== undefined ? patch.notes.trim() || undefined : existing.notes,
      month: patch.month !== undefined ? patch.month.trim() || undefined : existing.month,
    });
    this.state.transcripts = this.state.transcripts.map((t, i) => (i === idx ? updated : t));
    this.syncSpeakersFromCorpus();
    this.state.dirtyCount++;
    await this.persist();
    return { transcript: updated, meta: this.getMeta() };
  }

  async deleteTranscript(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    const existing = this.state.transcripts.find((t) => t.id === id);
    if (!existing) throw new Error(`Recording "${id}" not found`);
    this.pushUndo(`Delete "${existing.title}"`, 'transcripts');
    this.state.transcripts = this.state.transcripts.filter((t) => t.id !== id);
    this.state.igt = this.state.igt.filter((g) => g.recordingId !== id);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async saveAttestation(att: Omit<Attestation, 'id' | 'createdAt'> & { id?: string }): Promise<{ attestation: Attestation; meta: StudioMeta }> {
    await this.ensureLoaded();
    const record: Attestation = normalizeDeepText({
      ...att,
      id: att.id || `att_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      createdAt: new Date().toISOString(),
    });
    this.state.attestations = [record, ...this.state.attestations.filter((a) => a.id !== record.id)];

    // Single Source of Truth: immediately sync saved cut bounds into its parent transcript segment's word stamps
    if (record.recordingId) {
      const recIdx = this.state.transcripts.findIndex((t) => t.id === record.recordingId);
      if (recIdx >= 0) {
        const rec = this.state.transcripts[recIdx];
        const targetSegIdx = record.segmentId
          ? rec.segments.findIndex((s) => s.id === record.segmentId)
          : rec.segments.length === 1
            ? 0
            : rec.segments.findIndex(
                (s) =>
                  typeof s.start === 'number' &&
                  typeof s.end === 'number' &&
                  record.startSec >= s.start - 0.5 &&
                  record.endSec <= s.end + 0.5,
              );
        if (targetSegIdx >= 0) {
          const seg = rec.segments[targetSegIdx];
          if (seg.ld && seg.ld.trim()) {
            const segCuts = this.state.attestations.filter(
              (a) =>
                a.recordingId === rec.id &&
                (!a.segmentId || a.segmentId === seg.id),
            );
            const resolved = resolveSegmentWordStamps(seg, segCuts);
            if (resolved.length > 0) {
              const nextSeg: TranscriptSegment = {
                ...seg,
                words: resolved.map(({ word, start, end }) => ({ word, start, end })),
              };
              const nextSegs = rec.segments.map((s, i) => (i === targetSegIdx ? nextSeg : s));
              this.state.transcripts = this.state.transcripts.map((t, i) =>
                i === recIdx ? { ...t, segments: nextSegs } : t,
              );
            }
          }
        }
      }
    }

    this.syncSpeakersFromCorpus();
    this.state.dirtyCount++;
    await this.persist();
    return { attestation: record, meta: this.getMeta() };
  }

  async deleteAttestation(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    this.state.attestations = this.state.attestations.filter((a) => a.id !== id);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async saveStaging(
    item: Partial<StagingCandidate> & { word?: string },
  ): Promise<{ item: StagingCandidate; meta: StudioMeta }> {
    await this.ensureLoaded();
    const existing = item.id ? this.state.staging.find((s) => s.id === item.id) : undefined;
    const mergedWord = item.word !== undefined ? item.word : existing?.word || '';
    const cleanWord = normalizeOrthography(mergedWord).trim();
    const record: StagingCandidate = normalizeDeepText({
      ...(existing || {}),
      ...item,
      id: item.id || existing?.id || `stg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      word: cleanWord,
      normalizedWord: cleanWord ? foldForSearch(cleanWord) : '',
      entryType: item.entryType || existing?.entryType || 'word',
      pos: item.pos !== undefined ? item.pos.trim() || undefined : existing?.pos,
      gender: item.gender !== undefined ? item.gender.trim() || undefined : existing?.gender,
      plural: item.plural !== undefined ? item.plural.trim() || undefined : existing?.plural,
      meaning_en: item.meaning_en !== undefined ? item.meaning_en.trim() || undefined : existing?.meaning_en,
      meaning_he: item.meaning_he !== undefined ? item.meaning_he.trim() || undefined : existing?.meaning_he,
      rootGuess: item.rootGuess !== undefined ? item.rootGuess.trim() || undefined : existing?.rootGuess,
      notes: item.notes !== undefined ? item.notes.trim() || undefined : existing?.notes,
      source: item.source || existing?.source || 'manual',
      sourceType: item.sourceType !== undefined ? item.sourceType : existing?.sourceType,
      sourceMeta: item.sourceMeta !== undefined ? item.sourceMeta : existing?.sourceMeta,
      date: item.date !== undefined ? item.date : existing?.date,
      time: item.time !== undefined ? item.time : existing?.time,
      sender: item.sender !== undefined ? item.sender : existing?.sender,
      rawLine: item.rawLine !== undefined ? item.rawLine : existing?.rawLine,
      alreadyInGlossary:
        item.alreadyInGlossary !== undefined ? item.alreadyInGlossary : existing?.alreadyInGlossary,
      audios: item.audios !== undefined ? item.audios : existing?.audios,
      context: item.context !== undefined ? item.context : existing?.context,
      contextMessages: item.contextMessages !== undefined ? item.contextMessages : existing?.contextMessages,
      draftEntry: item.draftEntry !== undefined ? item.draftEntry : existing?.draftEntry,
      confidence: item.confidence !== undefined ? item.confidence : existing?.confidence,
      status: item.status || existing?.status || 'pending',
      createdAt: item.createdAt || existing?.createdAt || new Date().toISOString(),
    });
    const idx = this.state.staging.findIndex((s) => s.id === record.id);
    if (idx >= 0) {
      const next = [...this.state.staging];
      next[idx] = record;
      this.state.staging = next;
    } else {
      this.state.staging = [record, ...this.state.staging];
    }
    this.state.dirtyCount++;
    await this.persist();
    return { item: record, meta: this.getMeta() };
  }

  async deleteStaging(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    this.state.staging = this.state.staging.filter((s) => s.id !== id);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async clearStaging(): Promise<{ ok: boolean; cleared: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const cleared = this.state.staging.length;
    this.state.staging = [];
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, cleared, meta: this.getMeta() };
  }

  async dismissFlag(key: string, category: string): Promise<{ ok: boolean }> {
    await this.ensureLoaded();
    this.state.dismissed = [
      { key, category, created_at: new Date().toISOString() },
      ...this.state.dismissed.filter((d) => d.key !== key),
    ];
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true };
  }

  async restoreDismissed(key: string): Promise<{ ok: boolean }> {
    await this.ensureLoaded();
    this.state.dismissed = this.state.dismissed.filter((d) => d.key !== key);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true };
  }

  // ---- Audio Blob Storage in IndexedDB + Auto-Matching + Google Drive On-Demand Streaming ----
  async saveAudioBlob(blob: Blob, filenameRaw: string): Promise<{ filename: string; audioUrl: string; bytes: number }> {
    const safeName = `${Date.now()}_${filenameRaw.replace(/[^a-zA-Z0-9._-]/g, '_')}`;
    const { blob: normalizedBlob, mimeType } = normalizeBlobForPlayback(blob, safeName);
    const rec: LocalAudioRecord = {
      filename: safeName,
      blob: normalizedBlob,
      mimeType,
      bytes: normalizedBlob.size,
      dirty: true,
      updatedAt: new Date().toISOString(),
    };
    await idbPut(STORE_AUDIO, rec);
    this.cacheAudioBlob(rec);
    this.invalidateAudioIndex();
    const objectUrl = URL.createObjectURL(normalizedBlob);
    this.audioUrlCache.set(safeName, objectUrl);
    this.state.dirtyCount++;
    await this.persist();
    return {
      filename: safeName,
      audioUrl: `local_audio:${safeName}`,
      bytes: normalizedBlob.size,
    };
  }

  async getAudioFilenameSet(): Promise<Set<string>> {
    const idx = await this.ensureAudioKeyIndex();
    return idx.readySet;
  }

  hasSegmentAudioInSet(
    seg: TranscriptSegment,
    audioSet: Set<string>,
    parentRec?: TranscriptRecording,
  ): boolean {
    if (seg.driveFileId) return true;
    if (seg.audio_url && (seg.audio_url.startsWith('blob:') || seg.audio_url.startsWith('http'))) return true;
    const candidates = getSegmentAudioCandidates(seg);
    for (const c of candidates) {
      const base = basenameOf(c);
      if (audioSet.has(c) || audioSet.has(c.toLowerCase()) || audioSet.has(base) || audioSet.has(base.toLowerCase())) {
        return true;
      }
      const norm = normalizeAudioKey(c);
      if (norm && audioSet.has(`stem:${norm}`)) return true;
      const wa = extractWaMediaToken(c);
      if (wa && audioSet.has(`wa:${wa}`)) return true;
    }
    // For time-range segments inside a long recording, inherit the parent recording's audio readiness
    if (parentRec && !isMultiClipRecording(parentRec)) {
      if (parentRec.driveFileId) return true;
      if (parentRec.audio_url && (parentRec.audio_url.startsWith('blob:') || parentRec.audio_url.startsWith('http'))) {
        return true;
      }
      const recCands = [
        parentRec.local_filename,
        parentRec.audio_url ? basenameOf(parentRec.audio_url) : '',
        parentRec.id,
        parentRec.title,
      ].filter(Boolean) as string[];
      for (const c of recCands) {
        const base = basenameOf(c);
        if (audioSet.has(c) || audioSet.has(c.toLowerCase()) || audioSet.has(base) || audioSet.has(base.toLowerCase())) {
          return true;
        }
        const norm = normalizeAudioKey(c);
        if (norm && audioSet.has(`stem:${norm}`)) return true;
        const wa = extractWaMediaToken(c);
        if (wa && audioSet.has(`wa:${wa}`)) return true;
      }
    }
    return false;
  }

  countReadySegmentsInSet(rec: TranscriptRecording, audioSet: Set<string>): { ready: number; total: number } {
    const segs = rec.segments || [];
    let ready = 0;
    let total = 0;
    for (const s of segs) {
      const hasOwn = getSegmentAudioCandidates(s).length > 0 || Boolean(s.driveFileId);
      if (!hasOwn) continue;
      total++;
      if (this.hasSegmentAudioInSet(s, audioSet, rec)) ready++;
    }
    return { ready, total };
  }

  hasAudioInSet(rec: TranscriptRecording, audioSet: Set<string>): boolean {
    if (rec.driveFileId) return true;
    const candidates = [rec.local_filename, rec.audio_url ? basenameOf(rec.audio_url) : '', rec.id, rec.title].filter(Boolean) as string[];
    for (const c of candidates) {
      const base = basenameOf(c);
      if (audioSet.has(c) || audioSet.has(c.toLowerCase()) || audioSet.has(base) || audioSet.has(base.toLowerCase())) {
        return true;
      }
      const norm = normalizeAudioKey(c);
      if (norm && audioSet.has(`stem:${norm}`)) return true;
      const wa = extractWaMediaToken(c);
      if (wa && audioSet.has(`wa:${wa}`)) return true;
    }
    if (rec.audio_url && (rec.audio_url.startsWith('blob:') || rec.audio_url.startsWith('http'))) return true;
    // Also support monthly / multi-clip recordings where each segment owns an audio clip
    if (rec.segments?.some((s) => this.hasSegmentAudioInSet(s, audioSet))) return true;
    return false;
  }

  private findMatchingTranscriptIndex(filename: string): number {
    const base = basenameOf(filename);
    const baseLower = base.toLowerCase();
    const norm = normalizeAudioKey(base);
    const waToken = extractWaMediaToken(base);

    // 1. Exact filename or audio_url basename match
    const exactIdx = this.state.transcripts.findIndex((t) => {
      const lf = basenameOf(t.local_filename || '').toLowerCase();
      const au = basenameOf(t.audio_url || '').toLowerCase();
      return (lf && lf === baseLower) || (au && au === baseLower);
    });
    if (exactIdx >= 0) return exactIdx;

    // 2. WhatsApp PTT/AUD/iOS AUDIO token match
    if (waToken) {
      const waIdx = this.state.transcripts.findIndex((t) => {
        return (
          extractWaMediaToken(t.local_filename || '') === waToken ||
          extractWaMediaToken(t.audio_url || '') === waToken ||
          extractWaMediaToken(t.id || '') === waToken ||
          extractWaMediaToken(t.title || '') === waToken
        );
      });
      if (waIdx >= 0) return waIdx;
    }

    // 3. Normalized stem match against local_filename, audio_url, id, or title
    if (norm && norm.length >= 2) {
      const stemIdx = this.state.transcripts.findIndex((t) => {
        if (isMultiClipRecording(t)) return false;
        const candidates = [t.local_filename, t.audio_url, t.id, t.title].filter(Boolean) as string[];
        return candidates.some((c) => {
          const cn = normalizeAudioKey(c);
          return Boolean(cn && (cn === norm || (cn.length >= 6 && norm.length >= 6 && (cn.includes(norm) || norm.includes(cn)))));
        });
      });
      if (stemIdx >= 0) return stemIdx;
    }

    // 4. Token-overlap match for uploaded long recordings (e.g. "202405_Grandma_Interview.mp3" <-> "Grandma Interview 2024-05")
    const fileTokens = tokenizeAudioName(base);
    if (fileTokens.length >= 2 && !waToken) {
      const fileTokSet = new Set(fileTokens);
      let bestIdx = -1;
      let bestScore = 0;
      for (let i = 0; i < this.state.transcripts.length; i++) {
        const t = this.state.transcripts[i];
        if (isMultiClipRecording(t)) continue;
        const recTokens = tokenizeAudioName(`${t.local_filename || ''} ${t.title || ''} ${t.id || ''}`);
        if (recTokens.length < 2) continue;
        const uniqRec = new Set(recTokens);
        let hits = 0;
        for (const tok of fileTokSet) {
          if (uniqRec.has(tok)) hits++;
        }
        const ratio = hits / Math.min(fileTokSet.size, uniqRec.size);
        if (hits >= 2 && ratio >= 0.7 && hits > bestScore) {
          bestScore = hits;
          bestIdx = i;
        }
      }
      if (bestIdx >= 0) return bestIdx;
    }

    return -1;
  }

  private findMatchingSegment(filename: string): { recIdx: number; segIdx: number } | null {
    const base = basenameOf(filename);
    const baseLower = base.toLowerCase();
    const norm = normalizeAudioKey(base);
    const waToken = extractWaMediaToken(base);

    for (let r = 0; r < this.state.transcripts.length; r++) {
      const segs = this.state.transcripts[r].segments || [];
      for (let s = 0; s < segs.length; s++) {
        const cands = getSegmentAudioCandidates(segs[s]);
        if (!cands.length) continue;
        for (const c of cands) {
          const cb = basenameOf(c).toLowerCase();
          if (cb === baseLower) return { recIdx: r, segIdx: s };
          if (waToken && extractWaMediaToken(c) === waToken) return { recIdx: r, segIdx: s };
          if (norm && norm.length >= 3 && normalizeAudioKey(c) === norm) return { recIdx: r, segIdx: s };
        }
      }
    }
    return null;
  }

  private findMonthlyWhatsAppIndex(monthKey: string): number {
    const targetId = `wa_${monthKey.replace(/[^0-9a-z]+/gi, '_')}`;
    const exact = this.state.transcripts.findIndex(
      (t) => t.id === targetId || (t.month && t.month === monthKey && (t.source === 'whatsapp' || !t.local_filename)),
    );
    if (exact >= 0) return exact;
    if (monthKey !== 'undated') {
      const byTitle = this.state.transcripts.findIndex((t) => {
        const isWa = t.source === 'whatsapp' || /whatsapp/i.test(t.title || '') || t.id.startsWith('wa_');
        if (!isWa) return false;
        // Avoid matching single-clip PTT/AUD recordings
        if (extractWaMediaToken(t.id) || extractWaMediaToken(t.local_filename || '')) return false;
        return (t.title || '').includes(monthKey) || t.id.includes(monthKey) || t.id.includes(monthKey.replace('-', '_'));
      });
      if (byTitle >= 0) return byTitle;
    }
    return -1;
  }

  private ensureMonthlyWhatsAppRecording(monthKey: string): TranscriptRecording {
    const idx = this.findMonthlyWhatsAppIndex(monthKey);
    if (idx >= 0) {
      const existing = this.state.transcripts[idx];
      if (!existing.month && monthKey !== 'undated') existing.month = monthKey;
      return existing;
    }
    const rec: TranscriptRecording = {
      id: `wa_${monthKey.replace(/[^0-9a-z]+/gi, '_')}`,
      title: formatMonthTitle(monthKey),
      source: 'whatsapp',
      month: monthKey !== 'undated' ? monthKey : undefined,
      speaker: 'WhatsApp',
      segments: [],
    };
    this.state.transcripts.push(rec);
    return rec;
  }

  private sortMonthlySegments(rec: TranscriptRecording) {
    rec.segments.sort((a, b) => {
      const ka = a.audio_file || a.local_filename || a.date || a.id;
      const kb = b.audio_file || b.local_filename || b.date || b.id;
      return ka.localeCompare(kb);
    });
  }

  async importAudioFiles(
    files: File[],
    options?: {
      createUnmatched?: boolean;
      source?: string;
      speaker?: string;
      onProgress?: (done: number, total: number) => void;
    },
  ): Promise<{ matched: number; created: number; skipped: number; total: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const audioFiles = files.filter((f) => isAudioFilename(f.name));
    if (!audioFiles.length) {
      return { matched: 0, created: 0, skipped: files.length, total: 0, meta: this.getMeta() };
    }

    const createUnmatched = options?.createUnmatched !== false;
    const now = new Date().toISOString();
    const existingKeys = new Set(await idbGetAllKeys(STORE_AUDIO));
    let matched = 0;
    let created = 0;
    let done = 0;
    const batch: LocalAudioRecord[] = [];
    const touchedMonthlyRecs = new Set<TranscriptRecording>();

    const flushBatch = async () => {
      if (!batch.length) return;
      await idbPutBatch(STORE_AUDIO, batch.splice(0, batch.length));
      this.invalidateAudioIndex();
    };

    for (const file of audioFiles) {
      const filename = basenameOf(file.name);
      if (!filename) continue;
      if (!existingKeys.has(filename)) {
        const { blob, mimeType } = normalizeBlobForPlayback(file, filename);
        batch.push({
          filename,
          blob,
          mimeType,
          bytes: blob.size,
          dirty: true,
          updatedAt: now,
        });
        existingKeys.add(filename);
      }

      // 1. Check segment-level match inside monthly/multi-clip transcripts first
      const segHit = this.findMatchingSegment(filename);
      if (segHit) {
        const rec = this.state.transcripts[segHit.recIdx];
        const seg = rec.segments[segHit.segIdx];
        rec.segments[segHit.segIdx] = {
          ...seg,
          audio_file: seg.audio_file || filename,
          local_filename: filename,
          audio_url: `local_audio:${filename}`,
        };
        for (const att of this.state.attestations) {
          if (att.recordingId === rec.id && att.segmentId === seg.id) {
            att.audioFilename = filename;
            att.audioUrl = `local_audio:${filename}`;
          }
        }
        matched++;
      } else {
        // 2. Check recording-level match
        const idx = this.findMatchingTranscriptIndex(filename);
        if (idx >= 0) {
          const rec = this.state.transcripts[idx];
          const nextRec: TranscriptRecording = {
            ...rec,
            local_filename: filename,
            audio_url: `local_audio:${filename}`,
          };
          this.state.transcripts[idx] = nextRec;
          for (const att of this.state.attestations) {
            if (att.recordingId === rec.id && !att.audioFilename) {
              att.audioFilename = filename;
              att.audioUrl = `local_audio:${filename}`;
            }
          }
          matched++;
        } else if (createUnmatched) {
          const stem = stemOf(filename);
          const waTok = extractWaMediaToken(filename);
          if (waTok || options?.source === 'whatsapp') {
            // Group WhatsApp voice notes into monthly recordings!
            const monthKey = extractMonthKey(filename);
            const monthRec = this.ensureMonthlyWhatsAppRecording(monthKey);
            const waDate = /(?:PTT|AUD)-(\d{4})(\d{2})(\d{2})-WA/i.exec(filename);
            const dateStr = waDate ? `${waDate[1]}-${waDate[2]}-${waDate[3]}` : undefined;
            const segId = waTok || stem;
            monthRec.segments.push({
              id: segId,
              start: 0,
              end: 0,
              sender: options?.speaker || undefined,
              date: dateStr,
              audio_file: filename,
              local_filename: filename,
              audio_url: `local_audio:${filename}`,
              ld: '',
            });
            touchedMonthlyRecs.add(monthRec);
            created++;
          } else {
            const slug = stem
              .toLowerCase()
              .replace(/[^a-z0-9\u0590-\u05ff]+/g, '_')
              .replace(/^_|_$/g, '')
              .slice(0, 64);
            const recId = `rec_${slug || Date.now()}_${created}`;
            const existingIdIdx = this.state.transcripts.findIndex((t) => t.id === recId);
            if (existingIdIdx >= 0) {
              this.state.transcripts[existingIdIdx] = {
                ...this.state.transcripts[existingIdIdx],
                local_filename: filename,
                audio_url: `local_audio:${filename}`,
              };
              matched++;
            } else {
              this.state.transcripts.push({
                id: recId,
                title: stem,
                source: options?.source || 'local_audio',
                speaker: options?.speaker || '',
                local_filename: filename,
                audio_url: `local_audio:${filename}`,
                segments: [],
              });
              created++;
            }
          }
        }
      }

      done++;
      if (batch.length >= 25) {
        await flushBatch();
        options?.onProgress?.(done, audioFiles.length);
      }
    }

    for (const r of touchedMonthlyRecs) this.sortMonthlySegments(r);

    await flushBatch();
    options?.onProgress?.(audioFiles.length, audioFiles.length);
    this.relinkWhatsAppMessagesToTranscripts(Array.from(existingKeys));
    this.syncSpeakersFromCorpus();
    this.state.dirtyCount++;
    await this.persist();

    return {
      matched,
      created,
      skipped: files.length - audioFiles.length,
      total: audioFiles.length,
      meta: this.getMeta(),
    };
  }

  async linkAudioFileToRecording(
    recordingId: string,
    file: File,
  ): Promise<{ transcript: TranscriptRecording; filename: string; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.transcripts.findIndex((t) => t.id === recordingId);
    if (idx < 0) throw new Error(`Recording "${recordingId}" not found`);

    const filename = basenameOf(file.name) || `${recordingId}.mp3`;
    const { blob, mimeType } = normalizeBlobForPlayback(file, filename);
    const recAudio: LocalAudioRecord = {
      filename,
      blob,
      mimeType,
      bytes: blob.size,
      dirty: true,
      updatedAt: new Date().toISOString(),
    };
    await idbPut(STORE_AUDIO, recAudio);
    this.cacheAudioBlob(recAudio);
    this.invalidateAudioIndex();
    const prevUrl = this.audioUrlCache.get(filename);
    if (prevUrl) {
      try {
        URL.revokeObjectURL(prevUrl);
      } catch {
        // ignore
      }
    }
    this.audioUrlCache.set(filename, URL.createObjectURL(blob));

    const prevRec = this.state.transcripts[idx];
    const isLongRec = !isMultiClipRecording(prevRec);
    // For long recordings whose segments represent time ranges inside one audio file,
    // clear stale/identical per-segment filename pointers so every segment resolves directly to the linked file.
    const nextSegments = isLongRec
      ? (prevRec.segments || []).map((seg) => {
          const ownFile = seg.local_filename || seg.audio_file;
          if (ownFile && (ownFile === prevRec.local_filename || normalizeAudioKey(ownFile) === normalizeAudioKey(filename))) {
            return {
              ...seg,
              local_filename: undefined,
              audio_file: undefined,
              audio_url: undefined,
            };
          }
          return seg;
        })
      : prevRec.segments;

    const updated: TranscriptRecording = {
      ...prevRec,
      local_filename: filename,
      audio_url: `local_audio:${filename}`,
      segments: nextSegments,
    };
    this.state.transcripts = this.state.transcripts.map((t, i) => (i === idx ? updated : t));
    let attsChanged = false;
    const nextAtts = this.state.attestations.map((att) => {
      if (att.recordingId === recordingId && (isLongRec || !att.audioFilename)) {
        attsChanged = true;
        return { ...att, audioFilename: filename, audioUrl: `local_audio:${filename}` };
      }
      return att;
    });
    if (attsChanged) this.state.attestations = nextAtts;
    this.state.dirtyCount++;
    await this.persist();
    return { transcript: updated, filename, meta: this.getMeta() };
  }

  async linkAudioFileToSegment(
    recordingId: string,
    segmentId: string,
    file: File,
  ): Promise<{ transcript: TranscriptRecording; filename: string; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.transcripts.findIndex((t) => t.id === recordingId);
    if (idx < 0) throw new Error(`Recording "${recordingId}" not found`);

    const filename = basenameOf(file.name) || `${segmentId}.opus`;
    const { blob, mimeType } = normalizeBlobForPlayback(file, filename);
    const segAudioRec: LocalAudioRecord = {
      filename,
      blob,
      mimeType,
      bytes: blob.size,
      dirty: true,
      updatedAt: new Date().toISOString(),
    };
    await idbPut(STORE_AUDIO, segAudioRec);
    this.cacheAudioBlob(segAudioRec);
    this.invalidateAudioIndex();
    const prevUrl = this.audioUrlCache.get(filename);
    if (prevUrl) {
      try {
        URL.revokeObjectURL(prevUrl);
      } catch {
        // ignore
      }
    }
    this.audioUrlCache.set(filename, URL.createObjectURL(blob));

    const rec = this.state.transcripts[idx];
    const updated: TranscriptRecording = {
      ...rec,
      segments: rec.segments.map((s) =>
        s.id === segmentId
          ? { ...s, audio_file: filename, local_filename: filename, audio_url: `local_audio:${filename}` }
          : s,
      ),
    };
    this.state.transcripts[idx] = updated;
    for (const att of this.state.attestations) {
      if (att.recordingId === recordingId && att.segmentId === segmentId) {
        att.audioFilename = filename;
        att.audioUrl = `local_audio:${filename}`;
      }
    }
    this.state.dirtyCount++;
    await this.persist();
    return { transcript: updated, filename, meta: this.getMeta() };
  }

  async groupSingleWhatsAppRecordingsByMonth(): Promise<{ mergedCount: number; monthCount: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const singles = this.state.transcripts.filter((t) => {
      const isWa = t.source === 'whatsapp' || /^(?:wa_)?(?:ptt|aud)-/i.test(t.id);
      if (!isWa) return false;
      if (t.month) return false;
      return Boolean(extractWaMediaToken(t.id) || extractWaMediaToken(t.local_filename || '') || extractWaMediaToken(t.title || ''));
    });
    if (!singles.length) return { mergedCount: 0, monthCount: 0, meta: this.getMeta() };

    this.pushUndo('Group WhatsApp clips by month');
    const singleIds = new Set(singles.map((s) => s.id));
    this.state.transcripts = this.state.transcripts.filter((t) => !singleIds.has(t.id));

    const touchedMonths = new Set<TranscriptRecording>();
    for (const single of singles) {
      const fn = single.local_filename || basenameOf(single.audio_url || '') || single.id;
      const monthKey = extractMonthKey(fn, single.title);
      const monthRec = this.ensureMonthlyWhatsAppRecording(monthKey);
      touchedMonths.add(monthRec);
      const waTok = extractWaMediaToken(fn) || extractWaMediaToken(single.id);
      const waDate = /(?:PTT|AUD)-(\d{4})(\d{2})(\d{2})-WA/i.exec(fn);
      const dateStr = waDate ? `${waDate[1]}-${waDate[2]}-${waDate[3]}` : undefined;

      if (single.segments.length > 0) {
        for (const seg of single.segments) {
          const newSegId = single.segments.length === 1 && waTok ? waTok : seg.id;
          monthRec.segments.push({
            ...seg,
            id: newSegId,
            sender: seg.sender || single.speaker || undefined,
            date: seg.date || dateStr,
            audio_file: seg.audio_file || fn,
            local_filename: seg.local_filename || single.local_filename || fn,
            audio_url: seg.audio_url || single.audio_url || `local_audio:${fn}`,
            driveFileId: seg.driveFileId || single.driveFileId,
            notes: seg.notes || single.notes,
          });
          let attChanged = false;
          const nextAtts = this.state.attestations.map((att) => {
            if (att.recordingId === single.id && (!att.segmentId || att.segmentId === seg.id)) {
              attChanged = true;
              return {
                ...att,
                recordingId: monthRec.id,
                segmentId: newSegId,
                audioFilename: att.audioFilename || fn,
                audioUrl: att.audioUrl || `local_audio:${fn}`,
              };
            }
            return att;
          });
          if (attChanged) this.state.attestations = nextAtts;
          for (const g of this.state.igt) {
            if (g.recordingId === single.id && g.segmentId === seg.id) {
              g.recordingId = monthRec.id;
              g.segmentId = newSegId;
            }
          }
        }
      } else {
        const segId = waTok || stemOf(fn);
        monthRec.segments.push({
          id: segId,
          start: 0,
          end: 0,
          sender: single.speaker || undefined,
          date: dateStr,
          audio_file: fn,
          local_filename: single.local_filename || fn,
          audio_url: single.audio_url || `local_audio:${fn}`,
          driveFileId: single.driveFileId,
          ld: '',
          notes: single.notes,
        });
      }
    }

    for (const r of touchedMonths) this.sortMonthlySegments(r);
    this.state.dirtyCount++;
    await this.persist();
    return { mergedCount: singles.length, monthCount: touchedMonths.size, meta: this.getMeta() };
  }

  async getAudioStats(): Promise<{ count: number; bytes: number; pendingCount: number }> {
    const all = await idbGetAll<LocalAudioRecord>(STORE_AUDIO);
    let bytes = 0;
    let pendingCount = 0;
    for (const r of all) {
      bytes += r.bytes || r.blob?.size || 0;
      if (r.dirty) pendingCount++;
    }
    return { count: all.length, bytes, pendingCount };
  }

  private findDriveAudioEntry(ref: { audioUrl?: string; filename?: string; driveFileId?: string }): {
    fileId: string;
    name: string;
  } | null {
    if (ref.driveFileId) {
      const fname = ref.filename || basenameOf(ref.audioUrl || '') || `drive_${ref.driveFileId}.webm`;
      return { fileId: ref.driveFileId, name: fname };
    }
    const index = this.state.driveAudioIndex || {};
    const keys = Object.keys(index);
    if (!keys.length) return null;

    const rawCandidates = [
      ref.filename,
      ref.audioUrl?.startsWith('local_audio:') ? ref.audioUrl.slice(12) : basenameOf(ref.audioUrl || ''),
    ].filter(Boolean) as string[];

    for (const cand of rawCandidates) {
      const exact = index[cand] || index[basenameOf(cand)];
      if (exact?.fileId) return { fileId: exact.fileId, name: exact.name || cand };
    }

    for (const cand of rawCandidates) {
      const lower = basenameOf(cand).toLowerCase();
      const norm = normalizeAudioKey(cand);
      const wa = extractWaMediaToken(cand);
      const matchedKey = keys.find((k) => {
        const kb = basenameOf(k).toLowerCase();
        if (kb === lower) return true;
        if (wa && extractWaMediaToken(k) === wa) return true;
        if (norm && norm.length >= 2 && normalizeAudioKey(k) === norm) return true;
        return false;
      });
      if (matchedKey && index[matchedKey]?.fileId) {
        return { fileId: index[matchedKey].fileId, name: index[matchedKey].name || matchedKey };
      }
    }

    return null;
  }

  private async lookupAudioRecord(ref: { audioUrl?: string; filename?: string; driveFileId?: string }): Promise<LocalAudioRecord | null> {
    const rawCandidates = [
      ref.filename,
      ref.audioUrl?.startsWith('local_audio:') ? ref.audioUrl.slice(12) : basenameOf(ref.audioUrl || ''),
    ].filter(Boolean) as string[];
    if (rawCandidates.length === 0) return null;

    // 1. Instant O(1) RAM blob cache hit (0ms, zero IndexedDB transaction)
    for (const cand of rawCandidates) {
      const hit = this.audioBlobCache.get(cand) || this.audioBlobCache.get(basenameOf(cand));
      if (hit?.blob) {
        this.cacheAudioBlob(hit);
        return hit;
      }
    }

    // 2. O(1) pre-indexed key lookup (exact -> lowercase basename -> WhatsApp token -> normalized stem)
    const idx = await this.ensureAudioKeyIndex();
    let matchedKey: string | undefined;
    for (const cand of rawCandidates) {
      if (idx.exact.has(cand)) {
        matchedKey = cand;
        break;
      }
      const base = basenameOf(cand);
      if (base && idx.exact.has(base)) {
        matchedKey = base;
        break;
      }
      const lower = base.toLowerCase();
      const byLower = idx.lower.get(lower);
      if (byLower) {
        matchedKey = byLower;
        break;
      }
      const wa = extractWaMediaToken(cand);
      if (wa) {
        const byWa = idx.wa.get(wa);
        if (byWa) {
          matchedKey = byWa;
          break;
        }
      }
      const norm = normalizeAudioKey(cand);
      if (norm && norm.length >= 2) {
        const byStem = idx.stem.get(norm);
        if (byStem) {
          matchedKey = byStem;
          break;
        }
      }
    }

    if (!matchedKey) return null;
    const cachedMatched = this.audioBlobCache.get(matchedKey);
    if (cachedMatched?.blob) {
      this.cacheAudioBlob(cachedMatched);
      return cachedMatched;
    }
    const hit = await idbGet<LocalAudioRecord>(STORE_AUDIO, matchedKey);
    if (hit?.blob) {
      this.cacheAudioBlob(hit);
      return hit;
    }
    return null;
  }

  /**
   * Local-only audio blob lookup (RAM cache -> IndexedDB) without triggering Google Drive downloads.
   * Used by background precalc/preload so idle warming never consumes network bandwidth.
   */
  async getLocalAudioBlobOnly(ref: {
    audioUrl?: string;
    filename?: string;
    driveFileId?: string;
  }): Promise<{ blob: Blob; filename: string } | null> {
    await this.ensureLoaded();
    const local = await this.lookupAudioRecord(ref);
    if (local?.blob) {
      return { blob: local.blob, filename: local.filename };
    }
    return null;
  }

  async getAudioBlobByRef(ref: { audioUrl?: string; filename?: string; driveFileId?: string }): Promise<{ blob: Blob; filename: string } | null> {
    await this.ensureLoaded();
    const local = await this.lookupAudioRecord(ref);
    if (local?.blob) {
      return { blob: local.blob, filename: local.filename };
    }
    const driveHit = this.findDriveAudioEntry(ref);
    if (driveHit?.fileId) {
      const blob = await downloadDriveAudioBlob(driveHit.fileId);
      const cacheKey = driveHit.name || `drive_${driveHit.fileId}.webm`;
      const { blob: normBlob, mimeType } = normalizeBlobForPlayback(blob, cacheKey);
      const rec: LocalAudioRecord = {
        filename: cacheKey,
        blob: normBlob,
        mimeType,
        bytes: normBlob.size,
        driveFileId: driveHit.fileId,
        dirty: false,
        updatedAt: new Date().toISOString(),
      };
      await idbPut(STORE_AUDIO, rec);
      this.cacheAudioBlob(rec);
      this.invalidateAudioIndex();
      return { blob: normBlob, filename: cacheKey };
    }
    return null;
  }

  async resolvePlayableAudioUrl(ref: { audioUrl?: string; filename?: string; driveFileId?: string }): Promise<string | null> {
    const fname = ref.filename || basenameOf(ref.audioUrl || '');

    if (fname && this.audioUrlCache.has(fname)) {
      return this.audioUrlCache.get(fname)!;
    }

    const local = await this.lookupAudioRecord(ref);
    if (local?.blob) {
      const { blob } = normalizeBlobForPlayback(local.blob, local.filename);
      const url = URL.createObjectURL(blob);
      this.audioUrlCache.set(local.filename, url);
      if (fname) this.audioUrlCache.set(fname, url);
      return url;
    }

    // Fall back to private Google Drive on-demand download (cached in IndexedDB for offline replay!)
    const driveHit = this.findDriveAudioEntry(ref);
    if (driveHit?.fileId) {
      const blob = await downloadDriveAudioBlob(driveHit.fileId);
      const cacheKey = driveHit.name || `drive_${driveHit.fileId}.webm`;
      const { blob: normBlob, mimeType } = normalizeBlobForPlayback(blob, cacheKey);
      const rec: LocalAudioRecord = {
        filename: cacheKey,
        blob: normBlob,
        mimeType,
        bytes: normBlob.size,
        driveFileId: driveHit.fileId,
        dirty: false,
        updatedAt: new Date().toISOString(),
      };
      await idbPut(STORE_AUDIO, rec);
      this.cacheAudioBlob(rec);
      this.invalidateAudioIndex();
      const url = URL.createObjectURL(normBlob);
      this.audioUrlCache.set(cacheKey, url);
      if (fname) this.audioUrlCache.set(fname, url);
      return url;
    }

    if (ref.audioUrl && (ref.audioUrl.startsWith('blob:') || ref.audioUrl.startsWith('http'))) {
      return ref.audioUrl;
    }
    return null;
  }

  clearAudioObjectUrls() {
    for (const u of this.audioUrlCache.values()) {
      try {
        URL.revokeObjectURL(u);
      } catch {
        // ignore
      }
    }
    this.audioUrlCache.clear();
  }

  // ---- Google Drive Vault Sync Integration ----
  async buildDriveSnapshot(): Promise<DriveSyncSnapshot> {
    await this.ensureLoaded();
    const allAudio = await idbGetAll<LocalAudioRecord>(STORE_AUDIO);
    const pendingAudio = allAudio
      .filter((a) => a.dirty || !a.driveFileId)
      .map((a) => ({
        filename: a.filename,
        blob: a.blob,
        mimeType: a.mimeType,
        bytes: a.bytes,
      }));
    const lastSyncedTexts = (await idbGet<Record<string, string>>(STORE_WORKSPACE, 'drive_sync_baseline').catch(() => undefined)) || {};
    return {
      words: this.state.words,
      roots: this.state.roots,
      transcripts: this.state.transcripts,
      attestations: this.state.attestations,
      speakers: this.state.speakers,
      igt: this.state.igt,
      entryMeta: this.state.entryMeta,
      grammarSchema: this.state.grammarSchema,
      staging: this.state.staging,
      dismissed: this.state.dismissed,
      whatsappMessages: this.state.whatsappMessages,
      pendingAudio,
      lastSyncedHashes: this.state.driveFileHashes || {},
      lastSyncedTexts,
    };
  }

  async saveDriveBaselineTexts(texts: Record<string, string>) {
    const existing = (await idbGet<Record<string, string>>(STORE_WORKSPACE, 'drive_sync_baseline').catch(() => undefined)) || {};
    await idbPut(STORE_WORKSPACE, { ...existing, ...texts }, 'drive_sync_baseline').catch(() => {});
  }

  async markDriveSynced(result: {
    folderId: string;
    folderUrl: string;
    syncedAt: string;
    uploadedAudio: Record<string, { fileId: string; name: string; mimeType: string; size: number }>;
    syncedFileHashes?: Record<string, string>;
    syncedFileTexts?: Record<string, string>;
  }) {
    await this.ensureLoaded();
    this.state.driveFolderId = result.folderId;
    this.state.driveFolderUrl = result.folderUrl;
    this.state.lastDriveSyncAt = result.syncedAt;
    this.state.driveAudioIndex = { ...this.state.driveAudioIndex, ...result.uploadedAudio };
    if (result.syncedFileHashes) {
      this.state.driveFileHashes = {
        ...(this.state.driveFileHashes || {}),
        ...result.syncedFileHashes,
      };
    }
    if (result.syncedFileTexts && Object.keys(result.syncedFileTexts).length > 0) {
      await this.saveDriveBaselineTexts(result.syncedFileTexts);
    }
    this.state.dirtyCount = 0;

    // Mark local audio blobs synced with their Drive file IDs in parallel
    const allAudio = await idbGetAll<LocalAudioRecord>(STORE_AUDIO);
    const audioUpdates: Promise<void>[] = [];
    for (const a of allAudio) {
      const hit = result.uploadedAudio[a.filename];
      if (hit && (a.dirty || a.driveFileId !== hit.fileId)) {
        audioUpdates.push(idbPut(STORE_AUDIO, { ...a, driveFileId: hit.fileId, dirty: false }));
      }
    }
    if (audioUpdates.length > 0) await Promise.all(audioUpdates);

    // Link driveFileIds onto transcripts (including per-segment WhatsApp clips) & attestations
    const lookupDriveId = (raw?: string): string | undefined => {
      if (!raw) return undefined;
      const cleaned = raw.startsWith('local_audio:') ? raw.slice(12) : raw;
      const base = basenameOf(cleaned);
      return this.state.driveAudioIndex[cleaned]?.fileId || (base ? this.state.driveAudioIndex[base]?.fileId : undefined);
    };

    this.state.transcripts = this.state.transcripts.map((tr) => {
      const recDriveId = lookupDriveId(tr.local_filename || tr.audio_url) || tr.driveFileId;
      let segChanged = false;
      const nextSegs = (tr.segments || []).map((seg) => {
        const segHit =
          lookupDriveId(seg.local_filename) || lookupDriveId(seg.audio_file) || lookupDriveId(seg.audio_url);
        if (segHit && seg.driveFileId !== segHit) {
          segChanged = true;
          return { ...seg, driveFileId: segHit };
        }
        return seg;
      });
      if (recDriveId !== tr.driveFileId || segChanged) {
        return { ...tr, driveFileId: recDriveId, segments: segChanged ? nextSegs : tr.segments };
      }
      return tr;
    });
    this.state.attestations = this.state.attestations.map((att) => {
      const hitId = lookupDriveId(att.audioFilename || att.audioUrl);
      return hitId && att.driveFileId !== hitId ? { ...att, driveFileId: hitId } : att;
    });

    await this.persist();
  }

  async applyDrivePull(res: DrivePullResult) {
    await this.ensureLoaded();
    this.pushUndo('Pull vault from Google Drive');
    if (res.words) this.state.words = sortWordsInPlace([...res.words]);
    if (res.roots) this.state.roots = sortRootsInPlace([...res.roots]);
    if (res.words || res.roots) assignCanonicalIds(this.state.roots, this.state.words);
    if (res.transcripts) this.state.transcripts = res.transcripts;
    if (res.attestations) this.state.attestations = res.attestations;
    if (res.speakers) this.state.speakers = res.speakers;
    if (res.igt) this.state.igt = res.igt;
    if (res.entryMeta) this.state.entryMeta = res.entryMeta;
    if (res.grammarSchema) {
      this.state.grammarSchema = normalizeGrammarSchema(res.grammarSchema);
      clearGrammarEngineCache();
      this.surfaceIndexCache = null;
    }
    if (res.staging) this.state.staging = res.staging;
    if (res.dismissed) this.state.dismissed = res.dismissed;
    if (res.whatsappMessages) this.state.whatsappMessages = res.whatsappMessages;
    this.state.driveFolderId = res.folderId;
    this.state.driveFolderUrl = res.folderUrl;
    this.state.driveAudioIndex = res.audioIndex || {};
    const pulledHashes: Record<string, string> = {};
    if (res.rawTexts) {
      for (const [k, txt] of Object.entries(res.rawTexts)) {
        pulledHashes[k] = hashDriveContent(txt);
      }
      await idbPut(STORE_WORKSPACE, res.rawTexts, 'drive_sync_baseline').catch(() => {});
    }
    this.state.driveFileHashes = pulledHashes;
    this.state.lastDriveSyncAt = new Date().toISOString();
    this.state.dirtyCount = 0;
    this.relinkWhatsAppMessagesToTranscripts(await idbGetAllKeys(STORE_AUDIO).catch(() => [] as string[]));
    this.syncSpeakersFromCorpus();
    await this.persist();
  }

  async wipeLocalCache(): Promise<{ ok: boolean; clearedAudioFiles: number; meta: StudioMeta }> {
    const stats = await this.getAudioStats();
    this.clearAudioObjectUrls();
    this.undoStack = [];
    this.redoStack = [];
    const repo = this.state.githubRepo;
    const branch = this.state.githubBranch;
    this.state = { ...emptyWorkspace(), githubRepo: repo, githubBranch: branch };
    await idbClear(STORE_AUDIO);
    this.invalidateAudioIndex(true);
    await idbPut(STORE_WORKSPACE, {}, 'drive_sync_baseline').catch(() => {});
    await this.persist();
    return { ok: true, clearedAudioFiles: stats.count, meta: this.getMeta() };
  }

  // ---- Local Imports (YAML & Multi-File Data Pack) ----
  async importYaml(payload: { rootsYaml?: string; wordsYaml?: string; apply?: boolean }) {
    await this.ensureLoaded();
    const nextRoots = payload.rootsYaml ? parseRootsYaml(payload.rootsYaml) : this.state.roots;
    const nextWords = payload.wordsYaml ? parseWordsYaml(payload.wordsYaml) : this.state.words;
    if (payload.apply) {
      this.pushUndo('Import YAML files');
      assignCanonicalIds(nextRoots, nextWords);
      this.state.roots = sortRootsInPlace([...nextRoots]);
      this.state.words = sortWordsInPlace([...nextWords]);
      this.state.dirtyCount++;
      await this.persist();
    }
    return {
      applied: Boolean(payload.apply),
      rootsCount: nextRoots.length,
      wordsCount: nextWords.length,
      meta: this.getMeta(),
    };
  }

  parseStagingImport(rawText: string, format: 'json' | 'yaml' | 'auto' = 'auto'): StagingCandidate[] {
    const trimmed = (rawText || '').trim();
    if (!trimmed) return [];

    let parsed: unknown;
    if (format === 'json') {
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        parsed = yaml.load(trimmed);
      }
    } else if (format === 'yaml') {
      parsed = yaml.load(trimmed);
    } else {
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
        try {
          parsed = JSON.parse(trimmed);
        } catch {
          parsed = yaml.load(trimmed);
        }
      } else {
        parsed = yaml.load(trimmed);
      }
    }

    const now = new Date().toISOString();
    const rawItems: Array<{ item: unknown; forcedType?: 'word' | 'root' }> = [];

    if (Array.isArray(parsed)) {
      for (const item of parsed) rawItems.push({ item });
    } else if (parsed && typeof parsed === 'object') {
      const obj = parsed as Record<string, unknown>;
      const listKeys: Array<[string, 'word' | 'root' | undefined]> = [
        ['staging', undefined],
        ['candidates', undefined],
        ['items', undefined],
        ['pending', undefined],
        ['queue', undefined],
        ['staged_words', 'word'],
        ['words', 'word'],
        ['staged_roots', 'root'],
        ['roots', 'root'],
      ];
      let matchedContainer = false;
      for (const [k, ft] of listKeys) {
        if (Array.isArray(obj[k])) {
          matchedContainer = true;
          for (const item of obj[k] as unknown[]) rawItems.push({ item, forcedType: ft });
        }
      }
      if (!matchedContainer) {
        // Handle key-value map format: { "bēsa": { meaning_en: "house", ... } }
        for (const [k, v] of Object.entries(obj)) {
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            rawItems.push({ item: { word: k, ...(v as Record<string, unknown>) } });
          } else if (typeof v === 'string' && v.trim()) {
            rawItems.push({ item: { word: k, meaning_en: v.trim() } });
          }
        }
      }
    }

    const safeClone = <T,>(v: T): T => {
      try {
        return JSON.parse(JSON.stringify(v)) as T;
      } catch {
        return v;
      }
    };

    const joinUnique = (vals: Array<unknown>): string | undefined => {
      const seen = new Set<string>();
      const outList: string[] = [];
      for (const v of vals) {
        const s = typeof v === 'string' ? v.trim() : v != null ? String(v).trim() : '';
        if (!s || seen.has(s)) continue;
        seen.add(s);
        outList.push(s);
      }
      return outList.length ? outList.join('; ') : undefined;
    };

    const out: StagingCandidate[] = [];
    for (let i = 0; i < rawItems.length; i++) {
      const { item, forcedType } = rawItems[i];
      if (typeof item === 'string' && item.trim()) {
        const word = normalizeOrthography(item.trim());
        out.push({
          id: `stg_imp_${Date.now()}_${i}`,
          word,
          normalizedWord: foldForSearch(word),
          entryType: forcedType || 'word',
          source: 'manual',
          sourceMeta: 'Imported staging',
          status: 'pending',
          createdAt: now,
        });
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const entryObj =
        o.entry && typeof o.entry === 'object' && !Array.isArray(o.entry)
          ? (o.entry as Record<string, unknown>)
          : undefined;

      const inferredType: 'word' | 'root' =
        forcedType ||
        (o.kind === 'root' ||
        o.entryType === 'root' ||
        o.type === 'root' ||
        (entryObj && ('stems' in entryObj || ('root' in entryObj && !('word' in entryObj)))) ||
        (!o.word && !entryObj?.word && Boolean(o.root))
          ? 'root'
          : 'word');

      const rawWordCandidate =
        inferredType === 'root'
          ? entryObj?.root ?? o.root ?? o.word ?? o.headword ?? o.lemma ?? ''
          : entryObj?.word ?? o.word ?? o.headword ?? o.lemma ?? o.lishan_didan ?? o.ld ?? o.term ?? '';
      const rawWord = String(rawWordCandidate ?? '').trim();
      const rawLine = String(o.raw_line ?? o.rawLine ?? '').trim() || undefined;

      // Keep unanswered QA items that have empty entry.word / entry.root as long as they have raw_line or entry
      if (!rawWord && !rawLine && !entryObj) continue;

      const word = rawWord ? normalizeOrthography(rawWord) : '';
      const dataObj = entryObj || o;

      const meaningsArr = Array.isArray(dataObj.meanings)
        ? (dataObj.meanings as Array<Record<string, unknown>>)
        : [];
      const stemsArr = Array.isArray(dataObj.stems)
        ? (dataObj.stems as Array<Record<string, unknown>>)
        : [];
      const allStemMeanings: Array<Record<string, unknown>> = [];
      for (const st of stemsArr) {
        if (st && typeof st === 'object' && Array.isArray(st.meanings)) {
          for (const m of st.meanings) {
            if (m && typeof m === 'object') allStemMeanings.push(m as Record<string, unknown>);
          }
        }
      }

      const mEn =
        joinUnique([
          o.meaning_en,
          o.en,
          o.gloss_en,
          o.english,
          ...meaningsArr.map((m) => m?.meaning_en),
          ...allStemMeanings.map((m) => m?.meaning_en),
        ]) || undefined;
      const mHe =
        joinUnique([
          o.meaning_he,
          o.he,
          o.gloss_he,
          o.hebrew,
          ...meaningsArr.map((m) => m?.meaning_he),
          ...allStemMeanings.map((m) => m?.meaning_he),
        ]) || undefined;

      const formsObj =
        dataObj.forms && typeof dataObj.forms === 'object' && !Array.isArray(dataObj.forms)
          ? (dataObj.forms as Record<string, unknown>)
          : undefined;
      const rawPl = o.plural ?? formsObj?.plural;
      const plural = Array.isArray(rawPl)
        ? rawPl.map((x) => String(x || '').trim()).filter(Boolean).join(', ') || undefined
        : rawPl
          ? String(rawPl).trim() || undefined
          : undefined;

      // Structured WhatsApp context messages & flat context lines
      let contextMessages: StagingContextMessage[] | undefined;
      let ctxLines: string[] | undefined;
      const contextAudioList: string[] = [];

      if (Array.isArray(o.context)) {
        const objs: StagingContextMessage[] = [];
        const lines: string[] = [];
        for (const c of o.context) {
          if (typeof c === 'string') {
            if (c.trim()) lines.push(c.trim());
          } else if (c && typeof c === 'object') {
            const cm = c as Record<string, unknown>;
            const body = String(cm.body ?? cm.text ?? '').trim();
            const msgAudios = Array.isArray(cm.audios)
              ? cm.audios.map((a) => String(a || '').trim()).filter(Boolean)
              : [];
            for (const a of msgAudios) contextAudioList.push(a);
            const msg: StagingContextMessage = {
              date: cm.date != null ? String(cm.date).trim() || undefined : undefined,
              time: cm.time != null ? String(cm.time).trim() || undefined : undefined,
              sender: cm.sender != null ? String(cm.sender).trim() || undefined : undefined,
              body,
              audios: msgAudios.length ? msgAudios : undefined,
              is_target: Boolean(cm.is_target),
            };
            objs.push(msg);
            if (body) {
              const prefix = [msg.sender, msg.date, msg.time].filter(Boolean).join(' ');
              const formatted = prefix ? `${prefix}: ${body}` : body;
              if (msg.is_target) lines.unshift(formatted);
              else lines.push(formatted);
            }
          }
        }
        if (objs.length) contextMessages = objs;
        if (lines.length) ctxLines = lines;
      } else if (o.source_quote || o.quote || typeof o.context === 'string') {
        const s = String(o.source_quote || o.quote || o.context).trim();
        if (s) ctxLines = [s];
      }
      if (!ctxLines?.length && rawLine) {
        ctxLines = [rawLine];
      }

      // Audios (deduplicated, cloning YAML alias arrays safely)
      const topAudios = Array.isArray(o.audios)
        ? o.audios.map((a) => String(a || '').trim()).filter(Boolean)
        : [];
      const audioSet = new Set<string>(topAudios.length ? topAudios : contextAudioList);
      const audios = audioSet.size > 0 ? Array.from(audioSet) : undefined;

      const dateStr = o.date != null ? String(o.date).trim() || undefined : undefined;
      const timeStr = o.time != null ? String(o.time).trim() || undefined : undefined;
      const senderStr = o.sender != null ? String(o.sender).trim() || undefined : undefined;
      const sourceType =
        o.source_type != null
          ? String(o.source_type).trim() || undefined
          : o.sourceType != null
            ? String(o.sourceType).trim() || undefined
            : undefined;

      const rawStatus = String(o.status || '').trim().toLowerCase();
      const status: StagingCandidate['status'] =
        rawStatus === 'approved' || rawStatus === 'skipped' || rawStatus === 'dismissed'
          ? (rawStatus as StagingCandidate['status'])
          : 'pending';

      const validSources = ['whatsapp', 'transcript', 'manual', 'elicitation'];
      const inferredSource: StagingCandidate['source'] = validSources.includes(String(o.source))
        ? (String(o.source) as StagingCandidate['source'])
        : sourceType || contextMessages?.length || audios?.length || rawLine
          ? 'whatsapp'
          : 'manual';

      const sourceMeta =
        o.sourceMeta != null
          ? String(o.sourceMeta)
          : o.source_meta != null
            ? String(o.source_meta)
            : [sourceType, dateStr, timeStr, senderStr].filter(Boolean).join(' · ') || 'Imported staging';

      const rawPos = dataObj.pos ? String(dataObj.pos).trim() : '';
      const rawGender = dataObj.gender ? String(dataObj.gender).trim() : '';
      const rawRootGuess =
        o.rootGuess != null
          ? String(o.rootGuess).trim()
          : o.root_guess != null
            ? String(o.root_guess).trim()
            : inferredType === 'word' && typeof dataObj.root === 'string'
              ? dataObj.root.trim()
              : '';

      out.push({
        id: o.id != null && String(o.id).trim() ? String(o.id).trim() : `stg_imp_${Date.now()}_${i}`,
        word,
        normalizedWord: word ? foldForSearch(word) : '',
        entryType: inferredType,
        pos: rawPos || undefined,
        gender: rawGender || undefined,
        plural,
        meaning_en: mEn,
        meaning_he: mHe,
        rootGuess: rawRootGuess || undefined,
        notes: o.notes ? String(o.notes) : o.note ? String(o.note) : undefined,
        source: inferredSource,
        sourceType,
        sourceMeta,
        date: dateStr,
        time: timeStr,
        sender: senderStr,
        rawLine,
        alreadyInGlossary: Boolean(o.already_in_glossary ?? o.alreadyInGlossary),
        audios,
        context: ctxLines,
        contextMessages,
        draftEntry: entryObj ? safeClone(entryObj) : undefined,
        confidence: typeof o.confidence === 'number' ? o.confidence : undefined,
        status,
        createdAt: o.createdAt ? String(o.createdAt) : o.created_at ? String(o.created_at) : now,
      });
    }
    return out;
  }

  exportStagingYaml(): string {
    const serialized = this.state.staging.map((s) => {
      const entry =
        s.draftEntry && typeof s.draftEntry === 'object'
          ? JSON.parse(JSON.stringify(s.draftEntry))
          : s.entryType === 'root'
            ? {
                root: s.word || '',
                stems: [
                  {
                    stem: 'I',
                    bases: {},
                    meanings: [
                      {
                        transitivity: 'transitive',
                        meaning_en: s.meaning_en || '',
                        meaning_he: s.meaning_he || '',
                      },
                    ],
                  },
                ],
              }
            : {
                word: s.word || '',
                pos: s.pos || 'noun',
                ...(s.gender ? { gender: s.gender } : {}),
                ...(s.rootGuess ? { root: s.rootGuess } : {}),
                ...(s.plural ? { forms: { plural: s.plural } } : {}),
                meanings: [
                  {
                    meaning_en: s.meaning_en || '',
                    meaning_he: s.meaning_he || '',
                  },
                ],
              };

      // Sync top-level edited word/root back into exported draft entry
      if (s.entryType === 'root') {
        entry.root = s.word || entry.root || '';
      } else {
        entry.word = s.word || entry.word || '';
        if (s.pos) entry.pos = s.pos;
        if (s.gender) entry.gender = s.gender;
        if (s.rootGuess) entry.root = s.rootGuess;
        if (s.plural) {
          entry.forms = { ...(entry.forms || {}), plural: s.plural };
        }
      }

      const outObj: Record<string, unknown> = {
        id: s.id,
        kind: s.entryType,
        status: s.status === 'dismissed' ? 'skipped' : s.status,
      };
      if (s.sourceType) outObj.source_type = s.sourceType;
      if (s.date) outObj.date = s.date;
      if (s.time) outObj.time = s.time;
      if (s.sender) outObj.sender = s.sender;
      if (s.rawLine) outObj.raw_line = s.rawLine;
      if (s.audios?.length) outObj.audios = s.audios;
      if (s.contextMessages?.length) outObj.context = s.contextMessages;
      else if (s.context?.length) outObj.context = s.context;
      outObj.entry = entry;
      outObj.already_in_glossary = Boolean(s.alreadyInGlossary);
      if (s.notes) outObj.notes = s.notes;
      return outObj;
    });

    return yaml.dump(serialized, {
      noRefs: true,
      lineWidth: 120,
      sortKeys: false,
    });
  }

  private mergeImportedStaging(parsed: StagingCandidate[]): { added: number; updated: number } {
    const byId = new Map<string, number>();
    const byWordKey = new Set<string>();
    this.state.staging.forEach((s, idx) => {
      byId.set(s.id, idx);
      const folded = foldForSearch(s.word);
      if (folded) byWordKey.add(`${s.entryType}:${folded}`);
    });

    const newItems: StagingCandidate[] = [];
    let added = 0;
    let updated = 0;

    for (const c of parsed) {
      const existingIdx = byId.get(c.id);
      if (existingIdx !== undefined) {
        this.state.staging[existingIdx] = {
          ...this.state.staging[existingIdx],
          ...c,
        };
        updated++;
        continue;
      }

      // Only dedupe by normalized word when the item has a generated ID (no explicit staging ID)
      const isGeneratedId = c.id.startsWith('stg_imp_');
      const folded = foldForSearch(c.word);
      const wordKey = folded ? `${c.entryType}:${folded}` : '';
      if (isGeneratedId && wordKey && byWordKey.has(wordKey)) continue;

      if (wordKey) byWordKey.add(wordKey);
      byId.set(c.id, -1);
      newItems.push(c);
      added++;
    }

    if (newItems.length > 0) {
      this.state.staging = [...newItems, ...this.state.staging];
    }

    return { added, updated };
  }

  parseDismissedImport(
    rawText: string,
    format: 'json' | 'yaml',
  ): Array<{ key: string; category: string; created_at: string }> {
    const raw = format === 'yaml' ? yaml.load(rawText) : JSON.parse(rawText);
    const now = new Date().toISOString();
    const out: Array<{ key: string; category: string; created_at: string }> = [];

    const pushEntry = (val: unknown, fallbackCat: string) => {
      if (typeof val === 'string' && val.trim()) {
        const rawKey = val.trim();
        const key = rawKey.includes(':') || fallbackCat === 'imported' ? rawKey : `${fallbackCat}:${rawKey}`;
        out.push({ key, category: fallbackCat, created_at: now });
      } else if (val && typeof val === 'object') {
        const o = val as Record<string, unknown>;
        const k = String(o.key || o.id || '').trim();
        if (!k) return;
        out.push({
          key: k,
          category: String(o.category || fallbackCat || 'imported'),
          created_at: String(o.created_at || o.createdAt || now),
        });
      }
    };

    if (Array.isArray(raw)) {
      for (const d of raw) pushEntry(d, 'imported');
    } else if (raw && typeof raw === 'object') {
      const obj = raw as Record<string, unknown>;
      if (Array.isArray(obj.dismissed)) {
        for (const d of obj.dismissed) pushEntry(d, 'imported');
      } else if (Array.isArray(obj.items)) {
        for (const d of obj.items) pushEntry(d, 'imported');
      } else {
        for (const [cat, vals] of Object.entries(obj)) {
          if (Array.isArray(vals)) {
            for (const v of vals) pushEntry(v, cat);
          } else if (vals && typeof vals === 'object') {
            for (const [subK, subV] of Object.entries(vals as Record<string, unknown>)) {
              if (subV) pushEntry(subK, cat);
            }
          } else if (typeof vals === 'string' || vals === true) {
            pushEntry(typeof vals === 'string' ? vals : cat, 'imported');
          }
        }
      }
    }

    return out;
  }

  async importDismissedFile(
    rawText: string,
    filename: string,
  ): Promise<{ added: number; total: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const isYaml = /\.ya?ml$/i.test(filename);
    const parsed = this.parseDismissedImport(rawText, isYaml ? 'yaml' : 'json');
    const seen = new Set(this.state.dismissed.map((d) => d.key));
    let added = 0;
    for (const d of parsed) {
      if (!d.key || seen.has(d.key)) continue;
      seen.add(d.key);
      this.state.dismissed.unshift(d);
      added++;
    }
    if (added > 0) {
      this.state.dirtyCount++;
      await this.persist();
    }
    return { added, total: parsed.length, meta: this.getMeta() };
  }

  async importStagingFile(
    rawText: string,
    filename: string,
  ): Promise<{ added: number; updated: number; total: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const format: 'json' | 'yaml' | 'auto' = /\.ya?ml$/i.test(filename)
      ? 'yaml'
      : /\.json$/i.test(filename)
        ? 'json'
        : 'auto';
    const parsed = this.parseStagingImport(rawText, format);
    const { added, updated } = this.mergeImportedStaging(parsed);
    if (added > 0 || updated > 0) {
      const keys = await idbGetAllKeys(STORE_AUDIO).catch(() => [] as string[]);
      this.relinkWhatsAppMessagesToTranscripts(keys);
      this.state.dirtyCount++;
      await this.persist();
    }
    return { added, updated, total: parsed.length, meta: this.getMeta() };
  }

  /**
   * Relink WhatsApp chat messages (including `<Media omitted>` / `<המדיה לא נכללה>`)
   * to voice-note segments & local/Drive audio files using:
   *  1. Auto-detected MDY vs DMY date order (fixes 12/4/26 = Dec 4 vs Apr 12)
   *  2. Explicit audioFilename match
   *  3. Exact (isoDate, HH:MM, sender?) match from Staging contextMessages / audios
   *  4. Exact (isoDate, HH:MM) match from TranscriptSegment metadata
   *  5. Same-calendar-day (YYYY-MM-DD) chronological matching against PTT/AUD-YYYYMMDD-WA#### clips
   */
  relinkWhatsAppMessagesToTranscripts(extraAudioKeys: string[] = []): number {
    if (!this.state.whatsappMessages.length) return 0;

    // Gather all known audio filenames (transcripts + IndexedDB + Drive index + staging)
    const allAudioNames: string[] = [];
    for (const k of extraAudioKeys) if (isAudioFilename(k)) allAudioNames.push(basenameOf(k));
    for (const k of Object.keys(this.state.driveAudioIndex || {})) if (isAudioFilename(k)) allAudioNames.push(basenameOf(k));
    for (const tr of this.state.transcripts) {
      if (tr.local_filename) allAudioNames.push(basenameOf(tr.local_filename));
      for (const seg of tr.segments || []) {
        for (const c of getSegmentAudioCandidates(seg)) allAudioNames.push(basenameOf(c));
      }
    }
    for (const s of this.state.staging) {
      for (const af of s.audios || []) allAudioNames.push(basenameOf(af));
    }

    // Detect consistent MDY vs DMY date order across the chat
    const dateOrder = detectChatDateOrder(
      this.state.whatsappMessages.map((m) => m.date),
      allAudioNames,
    );

    // Ensure every IndexedDB / Drive WhatsApp PTT/AUD audio file has a monthly transcript segment
    const touchedMonthlyRecs = new Set<TranscriptRecording>();
    for (const rawKey of [...extraAudioKeys, ...Object.keys(this.state.driveAudioIndex || {})]) {
      const fn = basenameOf(rawKey);
      if (!fn || !isAudioFilename(fn)) continue;
      const waTok = extractWaMediaToken(fn);
      if (!waTok) continue;
      if (this.findMatchingSegment(fn) || this.findMatchingTranscriptIndex(fn) >= 0) continue;
      const monthKey = extractMonthKey(fn, undefined, dateOrder);
      const monthRec = this.ensureMonthlyWhatsAppRecording(monthKey);
      const isoInfo = extractAudioIsoDate(fn);
      const driveId = this.state.driveAudioIndex[fn]?.fileId || this.state.driveAudioIndex[rawKey]?.fileId;
      monthRec.segments.push({
        id: waTok,
        start: 0,
        end: 0,
        date: isoInfo?.isoDate,
        audio_file: fn,
        local_filename: fn,
        audio_url: `local_audio:${fn}`,
        driveFileId: driveId,
        ld: '',
      });
      touchedMonthlyRecs.add(monthRec);
    }
    for (const r of touchedMonthlyRecs) this.sortMonthlySegments(r);

    // Repair message month/year from detected date order
    let changes = touchedMonthlyRecs.size;
    const msgIsoDates: Array<string | null> = new Array(this.state.whatsappMessages.length).fill(null);
    for (let i = 0; i < this.state.whatsappMessages.length; i++) {
      const msg = this.state.whatsappMessages[i];
      const parsed = parseChatIsoDate(msg.date, dateOrder);
      if (parsed) {
        msgIsoDates[i] = parsed.isoDate;
        if (msg.month !== parsed.month) {
          msg.month = parsed.month;
          changes++;
        }
        if (msg.year !== parsed.year) {
          msg.year = parsed.year;
          changes++;
        }
      } else if (msg.audioFilename) {
        const audioIso = extractAudioIsoDate(msg.audioFilename);
        if (audioIso) {
          msgIsoDates[i] = audioIso.isoDate;
          const mo = audioIso.isoDate.slice(0, 7);
          const yr = parseInt(audioIso.isoDate.slice(0, 4), 10);
          if (msg.month !== mo) {
            msg.month = mo;
            changes++;
          }
          if (msg.year !== yr) {
            msg.year = yr;
            changes++;
          }
        }
      }
    }

    // Track used audio clips so we never double-assign the same voice note
    const usedSegKeys = new Set<string>();
    const usedFileKeys = new Set<string>();
    const markUsed = (recId?: string, segId?: string, filename?: string) => {
      if (recId && segId) usedSegKeys.add(`${recId}::${segId}`);
      if (filename) {
        const base = basenameOf(filename).toLowerCase();
        if (base) usedFileKeys.add(base);
        const wa = extractWaMediaToken(filename);
        if (wa) usedFileKeys.add(`wa:${wa}`);
      }
    };
    const isFileUsed = (filename?: string) => {
      if (!filename) return false;
      const base = basenameOf(filename).toLowerCase();
      const wa = extractWaMediaToken(filename);
      return usedFileKeys.has(base) || Boolean(wa && usedFileKeys.has(`wa:${wa}`));
    };

    const bindMsgToFilename = (msg: WhatsAppMessage, filenameRaw: string): boolean => {
      const fn = basenameOf(filenameRaw);
      if (!fn) return false;
      let changedLocal = false;
      if (msg.audioFilename !== fn) {
        msg.audioFilename = fn;
        changedLocal = true;
      }
      const segHit = this.findMatchingSegment(fn);
      if (segHit) {
        const rec = this.state.transcripts[segHit.recIdx];
        const seg = rec.segments[segHit.segIdx];
        if (msg.recordingId !== rec.id || msg.segmentId !== seg.id) {
          msg.recordingId = rec.id;
          msg.segmentId = seg.id;
          changedLocal = true;
        }
        if (!seg.sender && msg.sender) seg.sender = msg.sender;
        if (!seg.date && msg.date) seg.date = `${msg.date} ${msg.time}`.trim();
        markUsed(rec.id, seg.id, fn);
      } else {
        const recIdx = this.findMatchingTranscriptIndex(fn);
        if (recIdx >= 0) {
          const rec = this.state.transcripts[recIdx];
          const firstSegId = rec.segments[0]?.id;
          if (msg.recordingId !== rec.id || msg.segmentId !== firstSegId) {
            msg.recordingId = rec.id;
            msg.segmentId = firstSegId;
            changedLocal = true;
          }
          markUsed(rec.id, firstSegId, fn);
        } else {
          markUsed(undefined, undefined, fn);
        }
      }
      if (changedLocal) changes++;
      return true;
    };

    // Pass 1: Explicit filename match (already attached or previously linked)
    for (const msg of this.state.whatsappMessages) {
      if (!msg.audioFilename) continue;
      bindMsgToFilename(msg, msg.audioFilename);
    }

    // Pass 2: Exact (isoDate|HH:MM) match from Staging items & contextMessages!
    const stagingAudioByDateTimeSender = new Map<string, string[]>();
    const stagingAudioByDateTime = new Map<string, string[]>();
    const addStagingAudio = (dateRaw?: string, timeRaw?: string, senderRaw?: string, audios?: string[]) => {
      if (!dateRaw || !timeRaw || !audios?.length) return;
      const d = parseChatIsoDate(dateRaw, dateOrder);
      const t = normalizeTimeHHMM(timeRaw);
      if (!d || !t) return;
      const dtKey = `${d.isoDate}|${t}`;
      const listDt = stagingAudioByDateTime.get(dtKey) || [];
      for (const a of audios) {
        const b = basenameOf(a);
        if (b && !listDt.includes(b)) listDt.push(b);
      }
      stagingAudioByDateTime.set(dtKey, listDt);
      if (senderRaw?.trim()) {
        const dtsKey = `${dtKey}|${senderRaw.trim().toLowerCase()}`;
        const listDts = stagingAudioByDateTimeSender.get(dtsKey) || [];
        for (const a of audios) {
          const b = basenameOf(a);
          if (b && !listDts.includes(b)) listDts.push(b);
        }
        stagingAudioByDateTimeSender.set(dtsKey, listDts);
      }
    };
    for (const item of this.state.staging) {
      addStagingAudio(item.date, item.time, item.sender, item.audios);
      for (const cm of item.contextMessages || []) {
        addStagingAudio(cm.date, cm.time, cm.sender, cm.audios);
      }
    }

    for (let i = 0; i < this.state.whatsappMessages.length; i++) {
      const msg = this.state.whatsappMessages[i];
      if (msg.audioFilename) continue;
      const meta = parseWhatsAppMessageMeta(msg.text);
      if (!meta.isMediaOmitted) continue;
      const isoDate = msgIsoDates[i];
      const t = normalizeTimeHHMM(msg.time);
      if (!isoDate || !t) continue;
      const candidates =
        stagingAudioByDateTimeSender.get(`${isoDate}|${t}|${msg.sender.trim().toLowerCase()}`) ||
        stagingAudioByDateTime.get(`${isoDate}|${t}`);
      if (candidates?.length) {
        const pick = candidates.find((c) => !isFileUsed(c)) || candidates[0];
        if (pick) bindMsgToFilename(msg, pick);
      }
    }

    // Build catalog of all remaining unlinked voice-note segments & audio files by date & (date+time)
    interface VoiceClipCand {
      filename: string;
      isoDate: string;
      timeHHMM: string;
      seq: number;
      sender?: string;
      recId?: string;
      segId?: string;
    }
    const clipsByDateTime = new Map<string, VoiceClipCand[]>();
    const clipsByIsoDate = new Map<string, VoiceClipCand[]>();
    const seenClipKey = new Set<string>();

    const registerClip = (cand: VoiceClipCand) => {
      if (cand.recId && cand.segId && usedSegKeys.has(`${cand.recId}::${cand.segId}`)) return;
      if (isFileUsed(cand.filename)) return;
      const dedupeKey = extractWaMediaToken(cand.filename) || cand.filename.toLowerCase();
      if (seenClipKey.has(dedupeKey)) return;
      seenClipKey.add(dedupeKey);
      if (cand.isoDate && cand.timeHHMM) {
        const k = `${cand.isoDate}|${cand.timeHHMM}`;
        const arr = clipsByDateTime.get(k) || [];
        arr.push(cand);
        clipsByDateTime.set(k, arr);
      }
      if (cand.isoDate) {
        const arr = clipsByIsoDate.get(cand.isoDate) || [];
        arr.push(cand);
        clipsByIsoDate.set(cand.isoDate, arr);
      }
    };

    for (const tr of this.state.transcripts) {
      for (const seg of tr.segments || []) {
        const ref = getSegmentAudioRef(seg, tr);
        const fn = ref.filename;
        if (!fn) continue;
        const audioDate = extractAudioIsoDate(fn);
        const segParsedDate = parseChatIsoDate(seg.date, dateOrder);
        const isoDate = audioDate?.isoDate || segParsedDate?.isoDate || '';
        if (!isoDate) continue;
        const timeHHMM = normalizeTimeHHMM(seg.date);
        registerClip({
          filename: fn,
          isoDate,
          timeHHMM,
          seq: audioDate?.seq ?? 0,
          sender: seg.sender,
          recId: tr.id,
          segId: seg.id,
        });
      }
    }

    // Also include any audio file present in IndexedDB or Drive audio index that isn't in transcripts
    for (const rawKey of [...extraAudioKeys, ...Object.keys(this.state.driveAudioIndex || {})]) {
      const fn = basenameOf(rawKey);
      if (!fn || !isAudioFilename(fn)) continue;
      const audioDate = extractAudioIsoDate(fn);
      if (!audioDate) continue;
      registerClip({
        filename: fn,
        isoDate: audioDate.isoDate,
        timeHHMM: '',
        seq: audioDate.seq,
      });
    }

    // Pass 3: Exact (isoDate + HH:MM) match against segment metadata
    for (let i = 0; i < this.state.whatsappMessages.length; i++) {
      const msg = this.state.whatsappMessages[i];
      if (msg.audioFilename) continue;
      const meta = parseWhatsAppMessageMeta(msg.text);
      if (!meta.isMediaOmitted) continue;
      const isoDate = msgIsoDates[i];
      const t = normalizeTimeHHMM(msg.time);
      if (!isoDate || !t) continue;
      const dtCands = clipsByDateTime.get(`${isoDate}|${t}`);
      if (!dtCands?.length) continue;
      const pick = dtCands.find((c) => !isFileUsed(c.filename));
      if (pick) bindMsgToFilename(msg, pick.filename);
    }

    // Pass 4: Same-calendar-day chronological matching for remaining `<Media omitted>` messages!
    const omittedMsgsByDay = new Map<string, Array<{ idx: number; msg: WhatsAppMessage; isExplicitAudio: boolean }>>();
    for (let i = 0; i < this.state.whatsappMessages.length; i++) {
      const msg = this.state.whatsappMessages[i];
      if (msg.audioFilename) continue;
      const meta = parseWhatsAppMessageMeta(msg.text);
      if (!meta.isMediaOmitted) continue;
      // Skip explicit non-audio omitted tags (e.g. "image omitted", "sticker omitted")
      if (meta.omittedKind && meta.omittedKind !== 'media' && meta.omittedKind !== 'audio') continue;
      const isoDate = msgIsoDates[i];
      if (!isoDate) continue;
      const arr = omittedMsgsByDay.get(isoDate) || [];
      arr.push({ idx: i, msg, isExplicitAudio: meta.omittedKind === 'audio' });
      omittedMsgsByDay.set(isoDate, arr);
    }

    for (const [isoDate, dayMsgs] of omittedMsgsByDay.entries()) {
      const dayClips = (clipsByIsoDate.get(isoDate) || [])
        .filter((c) => !isFileUsed(c.filename))
        .sort((a, b) => a.seq - b.seq || a.filename.localeCompare(b.filename));
      if (!dayClips.length) continue;

      // Prefer explicit "audio omitted" first, then chronological order
      const orderedMsgs =
        dayMsgs.length > dayClips.length
          ? [
              ...dayMsgs.filter((m) => m.isExplicitAudio),
              ...dayMsgs.filter((m) => !m.isExplicitAudio),
            ]
          : dayMsgs;

      const pairCount = Math.min(orderedMsgs.length, dayClips.length);
      for (let p = 0; p < pairCount; p++) {
        bindMsgToFilename(orderedMsgs[p].msg, dayClips[p].filename);
      }
    }

    return changes;
  }

  async relinkWhatsAppAudio(): Promise<{ linkedChanges: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const keys = await idbGetAllKeys(STORE_AUDIO).catch(() => [] as string[]);
    const linkedChanges = this.relinkWhatsAppMessagesToTranscripts(keys);
    if (linkedChanges > 0) {
      this.state.dirtyCount++;
      await this.persist();
    }
    return { linkedChanges, meta: this.getMeta() };
  }

  async linkAudioToWhatsAppMessage(
    msgId: string,
    audioFilename: string,
    recordingId?: string,
    segmentId?: string,
  ): Promise<{ message: WhatsAppMessage; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.whatsappMessages.findIndex((m) => m.id === msgId);
    if (idx < 0) throw new Error(`Chat message "${msgId}" not found`);
    const msg = this.state.whatsappMessages[idx];
    const fn = basenameOf(audioFilename);
    let recId = recordingId;
    let segId = segmentId;
    if (!recId && fn) {
      const segHit = this.findMatchingSegment(fn);
      if (segHit) {
        recId = this.state.transcripts[segHit.recIdx].id;
        segId = this.state.transcripts[segHit.recIdx].segments[segHit.segIdx].id;
      } else {
        const recIdx = this.findMatchingTranscriptIndex(fn);
        if (recIdx >= 0) {
          recId = this.state.transcripts[recIdx].id;
          segId = this.state.transcripts[recIdx].segments[0]?.id;
        }
      }
    }
    const updated: WhatsAppMessage = {
      ...msg,
      audioFilename: fn || undefined,
      recordingId: recId,
      segmentId: segId,
    };
    this.state.whatsappMessages[idx] = updated;
    this.state.dirtyCount++;
    await this.persist();
    return { message: updated, meta: this.getMeta() };
  }

  private mergeWhatsAppMessages(incoming: WhatsAppMessage[]): number {
    if (!incoming.length) return 0;
    const sig = (m: Pick<WhatsAppMessage, 'date' | 'time' | 'sender' | 'text'>) =>
      `${m.date}|${m.time}|${m.sender.toLowerCase()}|${m.text.slice(0, 120)}`;
    const existingBySig = new Map<string, WhatsAppMessage>();
    for (const m of this.state.whatsappMessages) existingBySig.set(sig(m), m);

    let added = 0;
    for (const m of incoming) {
      const s = sig(m);
      const prev = existingBySig.get(s);
      if (prev) {
        if (!prev.audioFilename && m.audioFilename) prev.audioFilename = m.audioFilename;
        if (prev.month === 'undated' && m.month !== 'undated') prev.month = m.month;
        continue;
      }
      const nextMsg: WhatsAppMessage = {
        ...m,
        id: m.id || `wam_${Date.now()}_${added}`,
        index: this.state.whatsappMessages.length,
      };
      this.state.whatsappMessages.push(nextMsg);
      existingBySig.set(s, nextMsg);
      added++;
    }
    // Keep sequential indices
    this.state.whatsappMessages.forEach((m, idx) => {
      m.index = idx;
    });
    return added;
  }

  async markWhatsAppMessagesAnalyzed(ids: string[], analyzed = true): Promise<void> {
    await this.ensureLoaded();
    if (!ids.length) return;
    const set = new Set(ids);
    let changed = false;
    for (const m of this.state.whatsappMessages) {
      if (set.has(m.id) && Boolean(m.analyzed) !== analyzed) {
        m.analyzed = analyzed;
        changed = true;
      }
    }
    if (changed) {
      this.state.dirtyCount++;
      await this.persist();
    }
  }

  async resetWhatsAppAnalysis(month?: string): Promise<void> {
    await this.ensureLoaded();
    let changed = false;
    for (const m of this.state.whatsappMessages) {
      if ((!month || month === 'all' || m.month === month) && m.analyzed) {
        m.analyzed = false;
        changed = true;
      }
    }
    if (changed) {
      this.state.dirtyCount++;
      await this.persist();
    }
  }

  async updateWhatsAppMessage(
    id: string,
    patch: Partial<Pick<WhatsAppMessage, 'sender' | 'text' | 'date' | 'time' | 'analyzed'>>,
  ): Promise<{ message: WhatsAppMessage; meta: StudioMeta }> {
    await this.ensureLoaded();
    const idx = this.state.whatsappMessages.findIndex((m) => m.id === id);
    if (idx === -1) throw new Error(`Chat message "${id}" not found`);
    const prev = this.state.whatsappMessages[idx];
    this.pushUndo(`Edit chat message (${prev.sender})`);
    const next: WhatsAppMessage = {
      ...prev,
      ...(patch.sender !== undefined ? { sender: patch.sender.trim() || prev.sender } : {}),
      ...(patch.text !== undefined ? { text: patch.text } : {}),
      ...(patch.date !== undefined ? { date: patch.date } : {}),
      ...(patch.time !== undefined ? { time: patch.time } : {}),
      ...(patch.analyzed !== undefined ? { analyzed: patch.analyzed } : {}),
    };
    this.state.whatsappMessages[idx] = next;
    this.state.dirtyCount++;
    await this.persist();
    return { message: next, meta: this.getMeta() };
  }

  async deleteWhatsAppMessage(id: string): Promise<{ ok: boolean; meta: StudioMeta }> {
    await this.ensureLoaded();
    const target = this.state.whatsappMessages.find((m) => m.id === id);
    if (!target) return { ok: false, meta: this.getMeta() };
    this.pushUndo(`Delete chat message (${target.sender})`);
    this.state.whatsappMessages = this.state.whatsappMessages.filter((m) => m.id !== id);
    this.state.dirtyCount++;
    await this.persist();
    return { ok: true, meta: this.getMeta() };
  }

  async clearWhatsAppChat(): Promise<{ cleared: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const cleared = this.state.whatsappMessages.length;
    this.pushUndo(`Clear ${cleared} chat messages`);
    this.state.whatsappMessages = [];
    this.state.dirtyCount++;
    await this.persist();
    return { cleared, meta: this.getMeta() };
  }

  async deleteWhatsAppMonth(
    month: string,
    options?: { deleteMessages?: boolean; deleteRecordings?: boolean },
  ): Promise<{ deletedMessages: number; deletedRecordings: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    const targetMonth = month || 'undated';
    const deleteMessages = options?.deleteMessages ?? true;
    const deleteRecordings = options?.deleteRecordings ?? true;

    const matchingMsgs = deleteMessages
      ? this.state.whatsappMessages.filter((m) => (m.month || 'undated') === targetMonth)
      : [];
    const matchingRecs = deleteRecordings
      ? this.state.transcripts.filter(
          (t) =>
            (t.source === 'whatsapp' || Boolean(t.month) || /^(?:wa_|ptt-|aud-)/i.test(t.id)) &&
            (t.month || 'undated') === targetMonth,
        )
      : [];

    if (matchingMsgs.length === 0 && matchingRecs.length === 0) {
      return { deletedMessages: 0, deletedRecordings: 0, meta: this.getMeta() };
    }

    const label = targetMonth === 'undated' ? 'Undated' : targetMonth;
    this.pushUndo(`Delete chat month "${label}"`);

    if (matchingMsgs.length > 0) {
      this.state.whatsappMessages = this.state.whatsappMessages.filter(
        (m) => (m.month || 'undated') !== targetMonth,
      );
    }

    if (matchingRecs.length > 0) {
      const recIds = new Set(matchingRecs.map((r) => r.id));
      this.state.transcripts = this.state.transcripts.filter((t) => !recIds.has(t.id));
      this.state.igt = this.state.igt.filter((g) => !recIds.has(g.recordingId));
    }

    this.state.dirtyCount++;
    await this.persist();
    return {
      deletedMessages: matchingMsgs.length,
      deletedRecordings: matchingRecs.length,
      meta: this.getMeta(),
    };
  }

  async importDataPack(payload: {
    wordsYaml?: string;
    rootsYaml?: string;
    transcriptsJson?: string;
    dismissedJson?: string;
    dismissedFiles?: Array<{ name: string; text: string }>;
    attestationsJson?: string;
    speakersJson?: string;
    igtJson?: string;
    entryMetaJson?: string;
    archiveJson?: string;
    stagingJson?: string;
    stagedYaml?: string;
    stagingFiles?: Array<{ name: string; text: string }>;
    whatsappChatJson?: string;
    whatsappText?: string;
    audioFiles?: File[];
    onProgress?: (done: number, total: number) => void;
  }) {
    await this.ensureLoaded();
    this.pushUndo('Import local Data Pack');
    let importedWords = 0;
    let importedRoots = 0;
    let importedTranscripts = 0;
    let importedStaging = 0;
    let importedDismissed = 0;
    let importedChatMessages = 0;
    let matchedAudio = 0;
    let createdAudio = 0;

    if (payload.archiveJson) {
      const archive = JSON.parse(payload.archiveJson) as Partial<WorkspaceState>;
      if (Array.isArray(archive.words)) {
        this.state.words = sortWordsInPlace([...archive.words]);
        importedWords = this.state.words.length;
      }
      if (Array.isArray(archive.roots)) {
        this.state.roots = sortRootsInPlace([...archive.roots]);
        importedRoots = this.state.roots.length;
      }
      if (Array.isArray(archive.transcripts)) {
        this.state.transcripts = archive.transcripts;
        importedTranscripts = archive.transcripts.length;
      }
      if (Array.isArray(archive.attestations)) this.state.attestations = archive.attestations;
      if (Array.isArray(archive.speakers)) this.state.speakers = archive.speakers;
      if (Array.isArray(archive.igt)) this.state.igt = archive.igt;
      if (Array.isArray(archive.entryMeta)) this.state.entryMeta = archive.entryMeta;
      if (archive.grammarSchema) {
        this.state.grammarSchema = normalizeGrammarSchema(archive.grammarSchema);
        clearGrammarEngineCache();
        this.surfaceIndexCache = null;
      }
      if (Array.isArray(archive.whatsappMessages)) {
        importedChatMessages += this.mergeWhatsAppMessages(archive.whatsappMessages);
      }
    }

    if (payload.wordsYaml || payload.rootsYaml) {
      if (payload.rootsYaml) {
        this.state.roots = sortRootsInPlace(parseRootsYaml(payload.rootsYaml));
        importedRoots = this.state.roots.length;
      }
      if (payload.wordsYaml) {
        this.state.words = sortWordsInPlace(parseWordsYaml(payload.wordsYaml));
        importedWords = this.state.words.length;
      }
    }

    if (payload.transcriptsJson) {
      const parsed = JSON.parse(payload.transcriptsJson) as TranscriptRecording[] | { recordings?: TranscriptRecording[] };
      const recs = Array.isArray(parsed) ? parsed : parsed.recordings || [];
      this.state.transcripts = recs;
      importedTranscripts = recs.length;
    }
    if (payload.attestationsJson) {
      const parsed = JSON.parse(payload.attestationsJson);
      if (Array.isArray(parsed)) this.state.attestations = parsed;
    }
    if (payload.speakersJson) {
      const parsed = JSON.parse(payload.speakersJson);
      if (Array.isArray(parsed)) this.state.speakers = parsed;
    }
    if (payload.igtJson) {
      const parsed = JSON.parse(payload.igtJson);
      if (Array.isArray(parsed)) this.state.igt = parsed;
    }
    if (payload.entryMetaJson) {
      const parsed = JSON.parse(payload.entryMetaJson);
      if (Array.isArray(parsed)) this.state.entryMeta = parsed;
    }

    // Dismissed (single string or multiple files, merged cleanly)
    const dismissedSources: Array<{ name: string; text: string }> = [
      ...(payload.dismissedFiles || []),
      ...(payload.dismissedJson ? [{ name: 'dismissed.json', text: payload.dismissedJson }] : []),
    ];
    if (dismissedSources.length > 0) {
      const seenDism = new Set(this.state.dismissed.map((d) => d.key));
      for (const ds of dismissedSources) {
        const isYaml = /\.ya?ml$/i.test(ds.name);
        const list = this.parseDismissedImport(ds.text, isYaml ? 'yaml' : 'json');
        for (const d of list) {
          if (!d.key || seenDism.has(d.key)) continue;
          seenDism.add(d.key);
          this.state.dismissed.unshift(d);
          importedDismissed++;
        }
      }
    }

    // Staging (supports multiple JSON/YAML/TXT files + rich nested entry schema + anchors)
    const stagingSources: Array<{ name: string; text: string }> = [
      ...(payload.stagingFiles || []),
      ...(payload.stagingJson ? [{ name: 'staging.json', text: payload.stagingJson }] : []),
      ...(payload.stagedYaml ? [{ name: 'staged.yaml', text: payload.stagedYaml }] : []),
    ];
    if (stagingSources.length > 0) {
      for (const ss of stagingSources) {
        const format: 'json' | 'yaml' | 'auto' = /\.ya?ml$/i.test(ss.name)
          ? 'yaml'
          : /\.json$/i.test(ss.name)
            ? 'json'
            : 'auto';
        const parsed = this.parseStagingImport(ss.text, format);
        const { added, updated } = this.mergeImportedStaging(parsed);
        importedStaging += added + updated;
      }
    }

    if (payload.whatsappChatJson) {
      const parsedChat = JSON.parse(payload.whatsappChatJson);
      if (Array.isArray(parsedChat)) {
        importedChatMessages += this.mergeWhatsAppMessages(parsedChat as WhatsAppMessage[]);
      }
    }

    assignCanonicalIds(this.state.roots, this.state.words);
    this.relinkWhatsAppMessagesToTranscripts(await idbGetAllKeys(STORE_AUDIO).catch(() => [] as string[]));
    this.syncSpeakersFromCorpus();
    this.state.dirtyCount++;
    await this.persist();

    // If WhatsApp text +/or audio files were included in the migration folder, store chat + link & persist audio immediately
    if (payload.whatsappText) {
      const waRes = await this.importWhatsAppFolder({
        text: payload.whatsappText,
        audioFiles: payload.audioFiles || [],
        minYear: 2000,
        saveToStaging: true,
        importVoiceNotes: true,
        onProgress: payload.onProgress,
      });
      importedStaging += waRes.candidatesAdded;
      importedChatMessages += waRes.chatMessagesImported;
      matchedAudio += waRes.voiceNotesLinkedToChat;
      createdAudio += waRes.voiceNotesImported;
    } else if (payload.audioFiles && payload.audioFiles.length > 0) {
      const audRes = await this.importAudioFiles(payload.audioFiles, {
        createUnmatched: true,
        onProgress: payload.onProgress,
      });
      matchedAudio = audRes.matched;
      createdAudio = audRes.created;
    }

    return {
      ok: true,
      importedWords,
      importedRoots,
      importedTranscripts,
      importedStaging,
      importedDismissed,
      importedChatMessages,
      matchedAudio,
      createdAudio,
      meta: this.getMeta(),
    };
  }

  // ---- Pure Client-Side Linguistic Engines (Coverage, Lookup, Auto-Attest, Detectors, WhatsApp, Exports) ----
  computeCoverage(): CoverageReport {
    const cached = this.coverageCache;
    if (
      cached &&
      cached.words === this.state.words &&
      cached.roots === this.state.roots &&
      cached.attestations === this.state.attestations &&
      cached.entryMeta === this.state.entryMeta
    ) {
      return cached.report;
    }
    const report = computeCoverageReport(
      this.state.words,
      this.state.roots,
      this.state.attestations,
      new Map(this.state.entryMeta.map((m) => [m.entryId, m])),
    );
    this.coverageCache = {
      words: this.state.words,
      roots: this.state.roots,
      attestations: this.state.attestations,
      entryMeta: this.state.entryMeta,
      report,
    };
    return report;
  }

  private buildSurfaceIndex(): Map<string, SurfaceMatch[]> {
    const schema = this.getGrammarSchema();
    const cached = this.surfaceIndexCache;
    if (
      cached &&
      cached.words === this.state.words &&
      cached.roots === this.state.roots &&
      cached.attestations === this.state.attestations &&
      cached.grammarSchema === schema
    ) {
      return cached.index;
    }
    const index = new Map<string, SurfaceMatch[]>();
    const attCounts = new Map<string, number>();
    const attCountsByFormId = new Map<string, number>();
    for (const a of this.state.attestations) {
      const k = `${a.target.entryId}|${a.target.kind}|${a.target.formKey || ''}|${foldForSearch(a.target.surface)}`;
      attCounts.set(k, (attCounts.get(k) || 0) + 1);
      if (a.target.formId) {
        attCountsByFormId.set(a.target.formId, (attCountsByFormId.get(a.target.formId) || 0) + 1);
      }
    }
    const add = (surface: string, match: Omit<SurfaceMatch, 'attestationCount'>) => {
      const key = foldForSearch(surface);
      if (!key || key.length < 2) return;
      const attKey = `${match.entryId}|${match.slot.kind}|${match.slot.formKey || ''}|${key}`;
      const count =
        (match.formId ? attCountsByFormId.get(match.formId) || 0 : 0) ||
        attCounts.get(attKey) ||
        0;
      const entry: SurfaceMatch = { ...match, attestationCount: count };
      const arr = index.get(key) || [];
      const dup = arr.some(
        (x) =>
          x.entryId === entry.entryId &&
          x.slot.kind === entry.slot.kind &&
          (entry.formId ? x.formId === entry.formId : x.slot.surface === entry.slot.surface && x.slot.stemId === entry.slot.stemId),
      );
      if (!dup) {
        arr.push(entry);
        index.set(key, arr);
      }
    };
    for (const w of this.state.words) {
      const glossEn = (w.meanings || []).map((m) => m.meaning_en).filter(Boolean).slice(0, 2).join('; ');
      const glossHe = (w.meanings || []).map((m) => m.meaning_he).filter(Boolean).slice(0, 2).join('; ');
      add(w.word, {
        entryType: 'word',
        entryId: w.id,
        headword: w.word,
        slot: { kind: 'word_head', entryId: w.id, surface: w.word },
        glossEn,
        glossHe,
        pos: w.pos,
      });
      if (w.forms) {
        for (const [formKey, val] of Object.entries(w.forms)) {
          if (!val) continue;
          for (const v of Array.isArray(val) ? val : [val]) {
            if (!v) continue;
            add(v, {
              entryType: 'word',
              entryId: w.id,
              headword: w.word,
              slot: { kind: 'word_form', entryId: w.id, formKey, surface: v },
              glossEn,
              glossHe,
              pos: w.pos,
            });
          }
        }
      }
    }
    const cacheTag = `idx_${schema.version}_${Object.keys(schema.classes).length}_${schema.tenses.length}`;
    for (const r of this.state.roots) {
      const fallbackGlossEn = (r.stems || []).flatMap((s) => (s.meanings || []).map((m) => m.meaning_en)).filter(Boolean).slice(0, 2).join('; ');
      const fallbackGlossHe = (r.stems || []).flatMap((s) => (s.meanings || []).map((m) => m.meaning_he)).filter(Boolean).slice(0, 2).join('; ');
      for (const st of r.stems || []) {
        const stemGlossEn = (st.meanings || []).map((m) => m.meaning_en).filter(Boolean).slice(0, 2).join('; ') || fallbackGlossEn;
        const stemGlossHe = (st.meanings || []).map((m) => m.meaning_he).filter(Boolean).slice(0, 2).join('; ') || fallbackGlossHe;
        for (const [baseKey, val] of Object.entries(st.bases || {})) {
          if (!val) continue;
          add(val, {
            entryType: 'root',
            entryId: r.id,
            headword: r.root,
            slot: { kind: 'root_base', entryId: r.id, stemId: st.id, baseKey, surface: val },
            glossEn: stemGlossEn,
            glossHe: stemGlossHe,
            pos: `verb (${st.stem})`,
            stemLabel: st.stem,
          });
        }
        // Index all Tier-1 virtual verb forms generated by this stem's verb class + any custom overrides
        const vForms = buildVirtualFormsForStem(schema, r, st, {
          includeModifiers: false,
          cacheTag,
        });
        for (const vf of vForms) {
          if (!vf.surface) continue;
          add(vf.surface, {
            entryType: 'root',
            entryId: r.id,
            headword: r.root,
            slot: {
              kind: 'root_conjugated',
              entryId: r.id,
              stemId: st.id,
              formId: vf.id,
              formKey: vf.slotKey,
              tense: vf.tenseId,
              morph: vf.morphId,
              objectMorph: vf.objectMorphId,
              negated: vf.negated,
              surface: vf.surface,
            },
            glossEn: vf.glossEn || stemGlossEn,
            glossHe: vf.glossHe || stemGlossHe,
            pos: `verb (${st.stem} · ${vf.tenseLabel}${vf.morphLabel ? ` ${vf.morphLabel}` : ''})`,
            formId: vf.id,
            stemLabel: st.stem,
            mergedStems: vf.mergedStems,
            isVirtualVerbForm: true,
            isOverridden: vf.isOverridden,
            tenseLabel: vf.tenseLabel,
            morphLabel: vf.morphLabel,
          });
        }
      }
    }
    this.surfaceIndexCache = {
      words: this.state.words,
      roots: this.state.roots,
      attestations: this.state.attestations,
      grammarSchema: schema,
      index,
    };
    return index;
  }

  private matchSurface(idx: Map<string, SurfaceMatch[]>, token: string, allowFuzzy: boolean): SurfaceMatch[] {
    const cleanToken = (token || '').trim();
    // Direct lookup by deterministic virtual verb form ID (e.g. r0263-s0401-3ms-past)
    if (parseVirtualVerbFormId(cleanToken)) {
      const vf = resolveVirtualVerbFormById(this.getGrammarSchema(), this.state.roots, cleanToken);
      if (vf) {
        const count = this.state.attestations.filter((a) => a.target.formId === vf.id).length;
        return [
          {
            entryType: 'root',
            entryId: vf.rootId,
            headword: vf.rootText,
            slot: {
              kind: 'root_conjugated',
              entryId: vf.rootId,
              stemId: vf.stemId,
              formId: vf.id,
              formKey: vf.slotKey,
              tense: vf.tenseId,
              morph: vf.morphId,
              objectMorph: vf.objectMorphId,
              negated: vf.negated,
              surface: vf.surface,
            },
            glossEn: vf.glossEn,
            glossHe: vf.glossHe,
            pos: `verb (${vf.stemLabel} · ${vf.tenseLabel}${vf.morphLabel ? ` ${vf.morphLabel}` : ''})`,
            attestationCount: count,
            formId: vf.id,
            stemLabel: vf.stemLabel,
            mergedStems: vf.mergedStems,
            isVirtualVerbForm: true,
            isOverridden: vf.isOverridden,
            tenseLabel: vf.tenseLabel,
            morphLabel: vf.morphLabel,
          },
        ];
      }
    }

    const folded = foldForSearch(cleanToken);
    if (!folded) return [];
    const exact = idx.get(folded);
    if (exact?.length) return exact;

    // On-demand negation prefix match (e.g. "la qīmle" -> matches negated virtual form ID)
    const negPrefixMatch = /^(?:la|le)\s+(.+)$/i.exec(cleanToken);
    if (negPrefixMatch) {
      const innerMatches = idx.get(foldForSearch(negPrefixMatch[1]));
      if (innerMatches?.length) {
        return innerMatches.map((m) =>
          m.isVirtualVerbForm && m.formId
            ? {
                ...m,
                formId: `${m.formId}-neg`,
                slot: {
                  ...m.slot,
                  formId: `${m.formId}-neg`,
                  formKey: m.slot.formKey ? `${m.slot.formKey}-neg` : undefined,
                  negated: true,
                  surface: cleanToken,
                },
              }
            : m,
        );
      }
    }

    const stripped = folded.replace(/^(g|b|l|m|d|w|k|ba|la|ga|ma)/, '');
    if (stripped.length >= 2 && stripped !== folded) {
      const m = idx.get(stripped);
      if (m?.length) return m;
    }
    // Naghada nominal possessive suffixes (e.g. rēši -> rēša)
    const possBase = folded.replace(/(oxun|axun|ux|ax|av|an|un|i|u|e)$/, '');
    if (possBase.length >= 2 && possBase !== folded) {
      for (const cand of [`${possBase}a`, possBase, `${possBase}ta`]) {
        const m = idx.get(cand);
        if (m?.length) return m;
      }
    }
    if (!allowFuzzy) return [];
    const fuzzy: SurfaceMatch[] = [];
    for (const [k, matches] of idx.entries()) {
      if (k.length >= 3 && (k.startsWith(folded) || folded.startsWith(k)) && Math.abs(k.length - folded.length) <= 2) {
        fuzzy.push(...matches);
        if (fuzzy.length >= 6) break;
      }
    }
    return fuzzy.slice(0, 6);
  }

  lookupSurface(token: string): SurfaceMatch[] {
    return this.matchSurface(this.buildSurfaceIndex(), token, true);
  }

  previewAutoAttestations(recordingId?: string) {
    const idx = this.buildSurfaceIndex();
    const existingSig = new Set(
      this.state.attestations.map((a) => `${a.recordingId}|${a.segmentId || ''}|${a.target.entryId}|${foldForSearch(a.target.surface)}`),
    );
    const recs = recordingId
      ? this.state.transcripts.filter((t) => t.id === recordingId)
      : this.state.transcripts;

    const proposals: Array<{
      recordingId: string;
      segmentId: string;
      speaker: string;
      startSec: number;
      endSec: number;
      token: string;
      match: SurfaceMatch;
      contextLd: string;
      contextHe?: string;
      contextEn?: string;
      audioUrl?: string;
    }> = [];

    for (const rec of recs) {
      for (const seg of rec.segments || []) {
        const segAudio = getSegmentAudioRef(seg, rec);
        const timedWords = seg.words || [];
        if (timedWords.length > 0) {
          for (const tw of timedWords) {
            const parts = tw.word.split('-').map((p) => p.trim()).filter(Boolean);
            const totalLen = Math.max(1, parts.reduce((acc, p) => acc + p.length, 0));
            const span = Math.max(0.08, tw.end - tw.start);
            let cursor = tw.start;
            for (const part of parts) {
              const pStart = Number(cursor.toFixed(2));
              const pEnd = Number((cursor + span * (part.length / totalLen)).toFixed(2));
              cursor = pEnd;
              const matches = this.matchSurface(idx, part, false);
              if (!matches.length) continue;
              const best = matches.find((m) => m.slot.kind === 'word_form') || matches[0];
              const sig = `${rec.id}|${seg.id}|${best.entryId}|${foldForSearch(part)}`;
              if (existingSig.has(sig)) continue;
              existingSig.add(sig);
              proposals.push({
                recordingId: rec.id,
                segmentId: seg.id,
                speaker: seg.sender || rec.speaker || 'Naghada speaker',
                startSec: pStart,
                endSec: pEnd,
                token: part,
                match: best,
                contextLd: seg.ld,
                contextHe: seg.he,
                contextEn: seg.en,
                audioUrl: segAudio.audioUrl,
              });
            }
          }
        } else if (seg.ld && seg.end > seg.start) {
          const tokens = seg.ld.split(/[\s,.;:!?()\[\]"'״׳—–\-]+/).filter(Boolean);
          for (const tok of tokens) {
            const matches = this.matchSurface(idx, tok, false);
            if (!matches.length) continue;
            const best = matches.find((m) => m.slot.kind === 'word_form') || matches[0];
            const sig = `${rec.id}|${seg.id}|${best.entryId}|${foldForSearch(tok)}`;
            if (existingSig.has(sig)) continue;
            existingSig.add(sig);
            proposals.push({
              recordingId: rec.id,
              segmentId: seg.id,
              speaker: seg.sender || rec.speaker || 'Naghada speaker',
              startSec: seg.start,
              endSec: seg.end,
              token: tok,
              match: best,
              contextLd: seg.ld,
              contextHe: seg.he,
              contextEn: seg.en,
              audioUrl: segAudio.audioUrl,
            });
            if (proposals.length >= 150) return proposals;
          }
        }
      }
    }
    return proposals.slice(0, 150);
  }

  async runDetectors(): Promise<DetectorReport> {
    await this.ensureLoaded();
    const antonyms = await this.loadWordnetAntonyms();
    const { words, roots, transcripts, dismissed: dismissedArr } = this.state;
    const cached = this.detectorCache;
    if (
      cached &&
      cached.words === words &&
      cached.roots === roots &&
      cached.transcripts === transcripts &&
      cached.dismissed === dismissedArr &&
      cached.antonymsLoaded === this.antonymsLoaded
    ) {
      return cached.report;
    }
    const dismissed = new Set(dismissedArr.map((d) => d.key));
    const wordById = new Map(words.map((w) => [w.id, w]));
    const rootById = new Map(roots.map((r) => [r.id, r]));
    const isDism = (k: string) => dismissed.has(k);

    const wGloss = (w: WordEntry) => ({
      en: (w.meanings || []).map((m) => m.meaning_en).filter(Boolean).slice(0, 2).join('; '),
      he: (w.meanings || []).map((m) => m.meaning_he).filter(Boolean).slice(0, 2).join('; '),
    });
    const rGloss = (r: RootEntry) => ({
      en: (r.stems || []).flatMap((s) => (s.meanings || []).map((m) => m.meaning_en)).filter(Boolean).slice(0, 2).join('; '),
      he: (r.stems || []).flatMap((s) => (s.meanings || []).map((m) => m.meaning_he)).filter(Boolean).slice(0, 2).join('; '),
    });

    // 1. Duplicates
    const duplicates: DetectorDuplicate[] = [];
    const byFold = new Map<string, WordEntry[]>();
    for (const w of words) {
      const f = foldForSearch(w.word);
      if (!f) continue;
      const arr = byFold.get(f) || [];
      arr.push(w);
      byFold.set(f, arr);
    }
    for (const g of byFold.values()) {
      for (let i = 0; i < g.length; i++) {
        for (let j = i + 1; j < g.length; j++) {
          const [a, b] = [g[i], g[j]];
          const key = `dup:word:${[a.id, b.id].sort().join(':')}`;
          if (isDism(key)) continue;
          duplicates.push({
            key,
            entryType: 'word',
            entryA: { id: a.id, label: a.word, gloss: wGloss(a).en || wGloss(a).he },
            entryB: { id: b.id, label: b.word, gloss: wGloss(b).en || wGloss(b).he },
            reason: 'Same folded headword',
            similarity: 0.9,
          });
        }
      }
    }

    // 2. Multi-root matches
    const rootMatches: DetectorRootMatch[] = [];
    const rootSkels = roots.map((r) => ({
      root: r,
      skel: r.root.replace(/[+\-∅/\s]/g, '').toLowerCase().replace(/γ/g, 'ġ'),
      gloss: rGloss(r),
    }));
    for (const w of words) {
      if (w.root) continue;
      if (w.pos && ['particle', 'conjunction', 'interjection', 'pronoun', 'preposition'].includes(w.pos)) continue;
      const key = `rootmatch:${w.id}`;
      if (isDism(key)) continue;
      const skel = extractConsonantSkeleton(w.word);
      if (skel.length < 2) continue;
      const cands: DetectorRootMatch['candidates'] = [];
      for (const rs of rootSkels) {
        if (rs.skel.length < 2) continue;
        let score = 0;
        if (skel === rs.skel) score = 0.78;
        else if (skel.includes(rs.skel) && rs.skel.length >= 3) score = 0.58;
        else if (rs.skel.includes(skel) && skel.length >= 3) score = 0.5;
        if (score > 0) {
          cands.push({
            rootId: rs.root.id,
            root: rs.root.root,
            stems: (rs.root.stems || []).map((s) => s.stem),
            gloss: rs.gloss.en || rs.gloss.he,
            score,
          });
        }
      }
      if (cands.length) {
        cands.sort((a, b) => b.score - a.score);
        rootMatches.push({
          key,
          wordId: w.id,
          word: w.word,
          gloss: wGloss(w).en || wGloss(w).he,
          skeleton: skel,
          candidates: cands.slice(0, 6),
        });
      }
    }

    // 3. cf & Antonym gaps
    const cfGaps: DetectorCfGap[] = [];
    const checkCf = (sourceId: string, sourceLabel: string, cfs?: CfItem[]) => {
      for (const item of cfs || []) {
        const targetId = getCfId(item);
        if (!targetId) continue;
        const tw = wordById.get(targetId);
        const tr = rootById.get(targetId);
        if (!tw && !tr) {
          const key = `broken:${sourceId}:${targetId}`;
          if (!isDism(key)) {
            cfGaps.push({
              key,
              kind: 'broken_ref',
              sourceId,
              sourceLabel,
              targetId,
              targetLabel: targetId,
              detail: `Broken reference "${targetId}"`,
            });
          }
          continue;
        }
        if (isCfOneWay(item)) continue;
        const targetCfs = tw ? tw.cf : tr?.cf;
        if (!(targetCfs || []).some((c) => getCfId(c) === sourceId)) {
          const key = `asym:${sourceId}:${targetId}`;
          if (!isDism(key)) {
            cfGaps.push({
              key,
              kind: 'asymmetric_cf',
              sourceId,
              sourceLabel,
              targetId,
              targetLabel: tw ? tw.word : tr!.root,
              relation: typeof item === 'object' ? item.relation : undefined,
              detail: 'Missing reciprocal cf link',
            });
          }
        }
      }
    };
    for (const w of words) checkCf(w.id, w.word, w.cf);
    for (const r of roots) checkCf(r.id, r.root, r.cf);

    // WordNet antonyms
    const byEn = new Map<string, Array<{ word: WordEntry; pos: string }>>();
    for (const w of words) {
      for (const m of w.meanings || []) {
        const pos = (m.pos || w.pos || '').toLowerCase();
        for (const tok of (m.meaning_en || '').toLowerCase().split(/[,;/]+/).map((s) => s.replace(/^to\s+/, '').trim()).filter((s) => /^[a-z]{3,}$/.test(s))) {
          const arr = byEn.get(tok) || [];
          arr.push({ word: w, pos });
          byEn.set(tok, arr);
        }
      }
    }
    const seenAnt = new Set<string>();
    for (const [enW, list] of byEn.entries()) {
      for (const ant of antonyms[enW] || []) {
        for (const a of list) {
          for (const b of byEn.get(ant) || []) {
            if (a.word.id === b.word.id || (a.pos && b.pos && a.pos !== b.pos)) continue;
            const pk = [a.word.id, b.word.id].sort().join(':');
            if (seenAnt.has(pk)) continue;
            seenAnt.add(pk);
            if ((a.word.cf || []).some((c) => getCfId(c) === b.word.id)) continue;
            const key = `ant:${pk}`;
            if (!isDism(key)) {
              cfGaps.push({
                key,
                kind: 'wordnet_antonym',
                sourceId: a.word.id,
                sourceLabel: a.word.word,
                targetId: b.word.id,
                targetLabel: b.word.word,
                relation: 'antonym',
                detail: `Likely antonym: "${enW}" ↔ "${ant}"`,
              });
            }
          }
        }
      }
    }

    // 4. Schema issues
    const schemaIssues: DetectorSchemaIssue[] = [];
    for (const w of words) {
      const isPl = w.number === 'plural' || w.number === 'plurale_tantum';
      if (w.pos === 'noun' && !isPl && !w.gender && !isDism(`schema:${w.id}:gender`)) {
        schemaIssues.push({
          key: `schema:${w.id}:gender`,
          entryType: 'word',
          entryId: w.id,
          label: w.word,
          field: 'gender',
          severity: 'warn',
          message: 'Singular noun missing gender.',
        });
      }
      if (w.root) {
        const m = /\b(r\d{4})\b/.exec(w.root);
        if (m && !rootById.has(m[1]) && !isDism(`schema:${w.id}:broken_root`)) {
          schemaIssues.push({
            key: `schema:${w.id}:broken_root`,
            entryType: 'word',
            entryId: w.id,
            label: w.word,
            field: 'root',
            severity: 'error',
            message: `Root "${m[1]}" does not exist.`,
          });
        }
      }
      for (const m of w.meanings || []) {
        if ((!m.meaning_en || !m.meaning_he) && !isDism(`schema:${w.id}:${m.id}:gloss`)) {
          schemaIssues.push({
            key: `schema:${w.id}:${m.id}:gloss`,
            entryType: 'word',
            entryId: w.id,
            label: w.word,
            field: !m.meaning_he ? 'meaning_he' : 'meaning_en',
            severity: 'warn',
            message: `Missing ${!m.meaning_he ? 'Hebrew' : 'English'} gloss.`,
          });
        }
      }
    }

    // 5. Unindexed tokens (hyphen-aware)
    const idx = this.buildSurfaceIndex();
    const tokStats = new Map<string, { display: string; count: number; recs: Set<string>; sample: string }>();
    for (const rec of transcripts) {
      for (const seg of rec.segments || []) {
        const toks = (seg.ld || '')
          .replace(/\[\?\]/g, ' ')
          .split(/[\s,.;:!?()\[\]"'״׳—–\-]+/)
          .filter((t) => t.length >= 2 && /[a-zA-Zčšṣžġəāēīōū]/.test(t));
        for (const tok of toks) {
          const f = foldForSearch(tok);
          if (!f || f.length < 3 || this.matchSurface(idx, tok, false).length > 0) continue;
          const cur = tokStats.get(f) || { display: tok, count: 0, recs: new Set<string>(), sample: seg.ld.slice(0, 140) };
          cur.count++;
          cur.recs.add(rec.title);
          tokStats.set(f, cur);
        }
      }
    }
    const unindexedTokens: DetectorUnindexedToken[] = [];
    for (const [f, st] of tokStats.entries()) {
      if (st.count < 2 || isDism(`unindexed:${f}`)) continue;
      unindexedTokens.push({
        key: `unindexed:${f}`,
        token: st.display,
        count: st.count,
        recordings: [...st.recs],
        sampleContext: st.sample,
      });
    }
    unindexedTokens.sort((a, b) => b.count - a.count);

    const report: DetectorReport = {
      duplicates: duplicates.slice(0, 80),
      rootMatches: rootMatches.slice(0, 100),
      cfGaps: cfGaps.slice(0, 120),
      schemaIssues: schemaIssues.slice(0, 150),
      unindexedTokens: unindexedTokens.slice(0, 100),
      dismissedCount: dismissed.size,
    };
    this.detectorCache = {
      words,
      roots,
      transcripts,
      dismissed: dismissedArr,
      antonymsLoaded: this.antonymsLoaded,
      report,
    };
    return report;
  }

  buildElicitationQueue(): ElicitationItem[] {
    const { words, roots, transcripts, attestations, dismissed: dismissedArr } = this.state;
    const cached = this.elicitationCache;
    if (
      cached &&
      cached.words === words &&
      cached.roots === roots &&
      cached.transcripts === transcripts &&
      cached.attestations === attestations &&
      cached.dismissed === dismissedArr
    ) {
      return cached.items;
    }
    const dismissed = new Set(dismissedArr.map((d) => d.key));
    const attestedEntries = new Set(attestations.map((a) => a.target.entryId));
    const attestedSurfaces = new Set(attestations.map((a) => `${a.target.entryId}|${foldForSearch(a.target.surface)}`));
    const items: ElicitationItem[] = [];

    for (const rec of transcripts) {
      for (const seg of rec.segments || []) {
        if (!seg.ld?.includes('[?]')) continue;
        const id = `elicit:uncertain:${rec.id}:${seg.id}`;
        if (dismissed.has(id)) continue;
        const startSec = typeof seg.start === 'number' && Number.isFinite(seg.start) ? seg.start : 0;
        const endSec = typeof seg.end === 'number' && Number.isFinite(seg.end) ? seg.end : 0;
        const segAudio = getSegmentAudioRef(seg, rec);
        const spanLabel =
          endSec > startSec
            ? `${Math.floor(startSec)}s–${Math.floor(endSec)}s`
            : segAudio.filename || seg.id;
        items.push({
          id,
          category: 'uncertain_span',
          priority: 'high',
          title: `Verify uncertain clip in ${rec.title}`,
          promptHe: `להשמיע לסבתא (${spanLabel}) ולבדוק מה נאמר במקום [?]`,
          promptEn: `Play clip (${spanLabel}) to clarify uncertain transcription.`,
          recordingId: rec.id,
          segmentId: seg.id,
          startSec,
          endSec,
          contextLd: seg.ld,
        });
        if (items.length >= 20) break;
      }
    }

    for (const w of words) {
      const en = (w.meanings || []).map((m) => m.meaning_en).filter(Boolean).slice(0, 2).join('; ');
      const he = (w.meanings || []).map((m) => m.meaning_he).filter(Boolean).slice(0, 2).join('; ');
      if (w.forms) {
        for (const [fk, val] of Object.entries(w.forms)) {
          if (!val) continue;
          for (const v of Array.isArray(val) ? val : [val]) {
            if (!v || attestedSurfaces.has(`${w.id}|${foldForSearch(v)}`)) continue;
            const id = `elicit:form_audio:${w.id}:${fk}:${foldForSearch(v)}`;
            if (dismissed.has(id)) continue;
            const slot: TargetSlot = { kind: 'word_form', entryId: w.id, formKey: fk, surface: v };
            items.push({
              id,
              category: 'zero_audio',
              priority: fk === 'plural' ? 'high' : 'medium',
              title: `Record "${v}" (${fk} of ${w.word})`,
              promptHe: `איך אומרים "${v}" (${he || en}) במשפט?`,
              promptEn: `Record exact form "${v}" (${fk} of "${w.word}": ${en}).`,
              entryId: w.id,
              targetSlot: slot,
            });
            if (items.filter((x) => x.category === 'zero_audio').length >= 18) break;
          }
        }
      }
      if (!attestedEntries.has(w.id) && items.filter((x) => x.category === 'zero_audio').length < 28) {
        const id = `elicit:word_audio:${w.id}`;
        if (!dismissed.has(id)) {
          items.push({
            id,
            category: 'zero_audio',
            priority: 'medium',
            title: `Record headword "${w.word}"`,
            promptHe: `איך אומרים "${he || w.word}" בנגדה?`,
            promptEn: `Record pronunciation for "${w.word}" (${en}).`,
            entryId: w.id,
            targetSlot: { kind: 'word_head', entryId: w.id, surface: w.word },
          });
        }
      }
    }

    for (const w of words) {
      if (w.pos === 'noun' && w.number !== 'plural' && w.countability !== 'mass' && !w.forms?.plural) {
        const id = `elicit:missing_pl:${w.id}`;
        if (dismissed.has(id)) continue;
        const en = (w.meanings || []).map((m) => m.meaning_en).filter(Boolean).slice(0, 2).join('; ');
        const he = (w.meanings || []).map((m) => m.meaning_he).filter(Boolean).slice(0, 2).join('; ');
        items.push({
          id,
          category: 'missing_form',
          priority: 'medium',
          title: `Missing plural of "${w.word}"`,
          promptHe: `מה הרבים של "${w.word}" (${he || en})?`,
          promptEn: `Ask for the Naghada plural of "${w.word}" (${en}).`,
          entryId: w.id,
          targetSlot: { kind: 'word_form', entryId: w.id, formKey: 'plural', surface: `${w.word} (pl.)` },
        });
        if (items.filter((x) => x.category === 'missing_form').length >= 15) break;
      }
    }

    for (const r of roots) {
      for (const st of r.stems || []) {
        const bases = st.bases || {};
        if (!bases.imperative || !bases.past) {
          const missing = !bases.imperative ? 'imperative' : 'past';
          const id = `elicit:missing_base:${r.id}:${st.id}:${missing}`;
          if (dismissed.has(id)) continue;
          const en = (st.meanings || []).map((m) => m.meaning_en).filter(Boolean).slice(0, 2).join('; ');
          items.push({
            id,
            category: 'missing_base',
            priority: 'medium',
            title: `Missing ${missing} base for ${r.root} (${st.stem})`,
            promptHe: `איך אומרים ב${missing === 'imperative' ? 'ציווי' : 'עבר'}: ${r.root}?`,
            promptEn: `Ask for the ${missing} form of root ${r.root} stem ${st.stem} (${en}).`,
            entryId: r.id,
            targetSlot: { kind: 'root_base', entryId: r.id, stemId: st.id, baseKey: missing, surface: `${r.root} ${missing}` },
          });
        }
      }
    }

    this.elicitationCache = {
      words,
      roots,
      transcripts,
      attestations,
      dismissed: dismissedArr,
      items,
    };
    return items;
  }

  async extractWhatsApp(payload: {
    text?: string;
    messages?: WhatsAppMessage[];
    minYear?: number;
    month?: string;
    includeHebrewOnly?: boolean;
    saveToStaging?: boolean;
  }) {
    await this.ensureLoaded();
    const minYear = payload.minYear ?? 2000;
    const HEB_RE = /[\u0590-\u05FF]/;
    const LAT_RE = /[A-Za-zčšṣžġəāēīōū]/;

    const msgs: WhatsAppMessage[] = payload.messages
      ? payload.messages
      : parseWhatsAppChatMessages(payload.text || '');

    const filtered = msgs.filter((m) => {
      if (payload.month && payload.month !== 'all' && m.month !== payload.month) return false;
      if (m.year && m.year < minYear) return false;
      const meta = parseWhatsAppMessageMeta(m.text);
      return Boolean(meta.displayText.trim());
    });

    const existing = new Set<string>();
    for (const w of this.state.words) existing.add(foldForSearch(w.word));
    for (const r of this.state.roots) existing.add(foldForSearch(r.root));
    for (const s of this.state.staging) existing.add(foldForSearch(s.word));

    const found = new Map<string, StagingCandidate>();
    let skippedExisting = 0;

    const push = (rawWord: string, he: string, en: string, idx: number, conf: number) => {
      const word = normalizeOrthography(rawWord)
        .replace(/^["'״׳\-–—•*\s]+|["'״׳\-–—•*\s.,!?;:]+$/g, '')
        .trim();
      if (!word || word.length < 2 || word.length > 48 || /^https?:\/\//i.test(word) || /^\d+$/.test(word)) return;
      if (/\.(opus|ogg|mp3|m4a|jpg|jpeg|png|webp|mp4|pdf|vcf)$/i.test(word)) return;
      const folded = foldForSearch(word);
      if (!folded || folded.length < 2) return;
      if (existing.has(folded)) {
        skippedExisting++;
        return;
      }
      const ctx: string[] = [];
      for (let k = Math.max(0, idx - 1); k <= Math.min(filtered.length - 1, idx + 1); k++) {
        ctx.push(`${filtered[k].sender}: ${filtered[k].text.slice(0, 180)}`);
      }
      if (!found.has(folded)) {
        found.set(folded, {
          id: `stg_wa_${Date.now()}_${found.size}`,
          word,
          normalizedWord: folded,
          entryType: word.includes('-') && word.split('-').length >= 3 && word.length <= 10 ? 'root' : 'word',
          meaning_he: he.trim() || undefined,
          meaning_en: en.trim() || undefined,
          source: 'whatsapp',
          sourceMeta: `${filtered[idx].date} · ${filtered[idx].sender}`,
          context: ctx,
          confidence: conf,
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
      }
    };

    for (let i = 0; i < filtered.length; i++) {
      const cleanedMsg = parseWhatsAppMessageMeta(filtered[i].text).displayText;
      for (const ln of cleanedMsg.split('\n').map((s) => s.trim()).filter(Boolean)) {
        if (/(file attached|<attached:|מצורף קובץ)/i.test(ln)) continue;
        const pair = /^([^=\-–—:]{2,42})\s*(?:=|:|\s[-–—]\s)\s*(.{1,80})$/.exec(ln);
        if (pair) {
          const [left, right] = [pair[1].trim(), pair[2].trim()];
          if (LAT_RE.test(left) && HEB_RE.test(right)) { push(left, right, '', i, 0.92); continue; }
          if (HEB_RE.test(left) && LAT_RE.test(right)) { push(right, left, '', i, 0.92); continue; }
          if (LAT_RE.test(left) && LAT_RE.test(right) && left.split(/\s+/).length <= 3) { push(left, '', right, i, 0.78); continue; }
        }
        const paren = /^([^()]{2,38})\s*\(([^()]{2,60})\)/.exec(ln);
        if (paren) {
          if (LAT_RE.test(paren[1]) && HEB_RE.test(paren[2])) { push(paren[1], paren[2], '', i, 0.88); continue; }
          if (HEB_RE.test(paren[1]) && LAT_RE.test(paren[2])) { push(paren[2], paren[1], '', i, 0.88); continue; }
        }
        const ze = /([A-Za-zčšṣžġəāēīōū+∅'-]{2,30})\s+(?:זה|זאת|פירושו|כמו)\s+([\u0590-\u05FF\s"'-]{2,40})/.exec(ln);
        if (ze) push(ze[1], ze[2], '', i, 0.9);
      }
    }

    const candidates = [...found.values()];
    if (payload.saveToStaging && candidates.length > 0) {
      this.state.staging = [...candidates, ...this.state.staging];
      this.state.dirtyCount++;
      await this.persist();
    }
    return {
      totalMessages: msgs.length,
      filteredMessages: filtered.length,
      candidates,
      skippedExisting,
      meta: this.getMeta(),
    };
  }

  async importWhatsAppFolder(payload: {
    text?: string;
    audioFiles?: File[];
    minYear?: number;
    includeHebrewOnly?: boolean;
    saveToStaging?: boolean;
    importVoiceNotes?: boolean;
    onProgress?: (done: number, total: number) => void;
  }) {
    await this.ensureLoaded();
    const minYear = payload.minYear ?? 2000;

    // 1. Parse and PERSIST all chat messages so the full conversation (+ inline recordings) is visible & analyzable
    let totalMessages = 0;
    let filteredMessages = 0;
    let chatMessagesImported = 0;
    let candidatesAdded = 0;
    let skippedExisting = 0;
    const chatAudioMeta = new Map<string, { sender: string; date: string; year: number; time: string; context: string }>();

    if (payload.text && payload.text.trim()) {
      const parsedMsgs = parseWhatsAppChatMessages(payload.text);
      totalMessages = parsedMsgs.length;
      chatMessagesImported = this.mergeWhatsAppMessages(parsedMsgs);

      if (payload.saveToStaging !== false) {
        const textRes = await this.extractWhatsApp({
          messages: parsedMsgs,
          minYear,
          includeHebrewOnly: payload.includeHebrewOnly,
          saveToStaging: true,
        });
        filteredMessages = textRes.filteredMessages;
        candidatesAdded = textRes.candidates.length;
        skippedExisting = textRes.skippedExisting;
      } else {
        filteredMessages = parsedMsgs.filter((m) => !m.year || m.year >= minYear).length;
      }

      for (let i = 0; i < parsedMsgs.length; i++) {
        const msg = parsedMsgs[i];
        if (!msg.audioFilename) continue;
        const ctxLines: string[] = [];
        for (let k = Math.max(0, i - 2); k <= Math.min(parsedMsgs.length - 1, i + 2); k++) {
          if (k === i) continue;
          const neighbor = parsedMsgs[k];
          const meta = parseWhatsAppMessageMeta(neighbor.text, Boolean(neighbor.audioFilename));
          if (meta.isDeleted || meta.isNonAudioAttachment || meta.systemNotice) continue;
          const t = meta.displayText.replace(/\s+/g, ' ').trim();
          if (!t || isAudioFilename(t)) continue;
          ctxLines.push(`${neighbor.sender}: ${t.slice(0, 160)}`);
        }
        const metaObj = {
          sender: msg.sender,
          date: msg.date,
          year: msg.year,
          time: msg.time,
          context: ctxLines.join('\n'),
        };
        const fn = msg.audioFilename;
        chatAudioMeta.set(fn.toLowerCase(), metaObj);
        const waTok = extractWaMediaToken(fn);
        if (waTok) chatAudioMeta.set(`wa:${waTok}`, metaObj);
        const norm = normalizeAudioKey(fn);
        if (norm) chatAudioMeta.set(`stem:${norm}`, metaObj);
      }
    }

    // 2. Import voice notes & audio files from the folder into IndexedDB + monthly TranscriptRecording
    const rawFiles = payload.audioFiles || [];
    const audioOnly = rawFiles.filter((f) => isAudioFilename(f.name));
    const ignoredFiles = rawFiles.length - audioOnly.length;
    let voiceNotesImported = 0;
    let voiceNotesLinkedToChat = 0;

    if (payload.importVoiceNotes !== false && audioOnly.length > 0) {
      const selectedFiles = audioOnly.filter((f) => {
        const base = basenameOf(f.name);
        const waTok = extractWaMediaToken(base);
        const meta =
          chatAudioMeta.get(base.toLowerCase()) ||
          (waTok ? chatAudioMeta.get(`wa:${waTok}`) : undefined) ||
          chatAudioMeta.get(`stem:${normalizeAudioKey(base)}`);
        if (meta && meta.year) return meta.year >= minYear;
        const yrMatch = /(?:PTT|AUD)-(\d{4})\d{4}-WA/i.exec(base);
        if (yrMatch) return parseInt(yrMatch[1], 10) >= minYear;
        return true;
      });

      const existingKeys = new Set(await idbGetAllKeys(STORE_AUDIO));
      const now = new Date().toISOString();
      const batch: LocalAudioRecord[] = [];
      const touchedMonths = new Set<TranscriptRecording>();
      let done = 0;

      const flush = async () => {
        if (!batch.length) return;
        await idbPutBatch(STORE_AUDIO, batch.splice(0, batch.length));
        this.invalidateAudioIndex();
      };

      for (const file of selectedFiles) {
        const filename = basenameOf(file.name);
        if (!filename) continue;
        if (!existingKeys.has(filename)) {
          const { blob, mimeType } = normalizeBlobForPlayback(file, filename);
          batch.push({
            filename,
            blob,
            mimeType,
            bytes: blob.size,
            dirty: true,
            updatedAt: now,
          });
          existingKeys.add(filename);
        }

        const waTok = extractWaMediaToken(filename);
        const meta =
          chatAudioMeta.get(filename.toLowerCase()) ||
          (waTok ? chatAudioMeta.get(`wa:${waTok}`) : undefined) ||
          chatAudioMeta.get(`stem:${normalizeAudioKey(filename)}`);
        if (meta) voiceNotesLinkedToChat++;

        const stem = stemOf(filename);
        const waDate = /(?:PTT|AUD)-(\d{4})(\d{2})(\d{2})-WA/i.exec(filename);
        const dateLabel = meta ? `${meta.date} ${meta.time}`.trim() : waDate ? `${waDate[1]}-${waDate[2]}-${waDate[3]}` : '';

        const segHit = this.findMatchingSegment(filename);
        if (segHit) {
          const rec = this.state.transcripts[segHit.recIdx];
          const prevSeg = rec.segments[segHit.segIdx];
          rec.segments[segHit.segIdx] = {
            ...prevSeg,
            sender: prevSeg.sender || meta?.sender || undefined,
            date: prevSeg.date || dateLabel || undefined,
            audio_file: prevSeg.audio_file || filename,
            local_filename: filename,
            audio_url: `local_audio:${filename}`,
            notes: prevSeg.notes || meta?.context || undefined,
          };
          touchedMonths.add(rec);
        } else {
          const monthKey = extractMonthKey(filename, meta?.date);
          const monthRec = this.ensureMonthlyWhatsAppRecording(monthKey);
          const segId = waTok || stem;
          monthRec.segments.push({
            id: segId,
            start: 0,
            end: 0,
            sender: meta?.sender || undefined,
            date: dateLabel || undefined,
            audio_file: filename,
            local_filename: filename,
            audio_url: `local_audio:${filename}`,
            ld: '',
            notes: meta?.context || undefined,
          });
          touchedMonths.add(monthRec);
          voiceNotesImported++;
        }

        done++;
        if (batch.length >= 25) {
          await flush();
          payload.onProgress?.(done, selectedFiles.length);
        }
      }

      for (const r of touchedMonths) this.sortMonthlySegments(r);
      await flush();
      payload.onProgress?.(selectedFiles.length, selectedFiles.length);
    }

    this.relinkWhatsAppMessagesToTranscripts(await idbGetAllKeys(STORE_AUDIO).catch(() => [] as string[]));
    this.syncSpeakersFromCorpus();
    this.state.dirtyCount++;
    await this.persist();

    return {
      totalMessages,
      filteredMessages,
      chatMessagesImported,
      candidatesAdded,
      skippedExisting,
      voiceNotesImported,
      voiceNotesLinkedToChat,
      ignoredFiles,
      meta: this.getMeta(),
    };
  }

  // ---- Pure Client-Side Archival Exports (STRICTLY CURATED CORPUS ONLY — NEVER staging or dismissed!) ----
  downloadCuratedExport(
    kind: 'words_yaml' | 'roots_yaml' | 'latex' | 'lift' | 'bibtex' | 'citation_cff' | 'archive_json' | 'elan',
    options?: { excludePrivate?: boolean; recordingId?: string },
  ) {
    const excludePrivate = Boolean(options?.excludePrivate);
    const { words, roots, transcripts, attestations, speakers, igt, entryMeta } = this.state;
    let content = '';
    let mime = 'text/plain; charset=utf-8';
    let filename = 'export.txt';

    if (kind === 'words_yaml') {
      content = dumpCanonicalYaml(words, false);
      mime = 'text/yaml; charset=utf-8';
      filename = 'words.yaml';
    } else if (kind === 'roots_yaml') {
      content = dumpCanonicalYaml(roots, true);
      mime = 'text/yaml; charset=utf-8';
      filename = 'roots.yaml';
    } else if (kind === 'latex') {
      content = generateLatexSource(words, roots, entryMeta);
      mime = 'application/x-tex; charset=utf-8';
      filename = 'naghada-glossary.tex';
    } else if (kind === 'lift') {
      content = generateLiftXml(words, roots, entryMeta);
      mime = 'application/xml; charset=utf-8';
      filename = 'naghada-dictionary.lift';
    } else if (kind === 'bibtex') {
      content = generateBibTex(words.length, roots.length, this.state.githubRepo || 'Private Google Drive Vault');
      mime = 'application/x-bibtex; charset=utf-8';
      filename = 'naghada-lishan-didan.bib';
    } else if (kind === 'citation_cff') {
      content = generateCitationCff(words.length, roots.length, this.state.githubRepo || 'Private Google Drive Vault');
      mime = 'text/yaml; charset=utf-8';
      filename = 'CITATION.cff';
    } else if (kind === 'archive_json') {
      content = JSON.stringify(
        generatePreservationBundle(words, roots, transcripts, attestations, speakers, igt, entryMeta, excludePrivate),
        null,
        2,
      );
      mime = 'application/json; charset=utf-8';
      filename = 'naghada-forever-archive.json';
    } else if (kind === 'elan') {
      const rec = transcripts.find((t) => t.id === options?.recordingId) || transcripts[0];
      if (!rec) throw new Error('No recording available to export');
      const atts = filterByPrivacyTier(attestations, speakers, excludePrivate);
      content = generateElanEaf(rec, atts, igt.filter((g) => g.recordingId === rec.id));
      mime = 'application/xml; charset=utf-8';
      filename = `${rec.id.replace(/[^a-zA-Z0-9._-]/g, '_')}.eaf`;
    }

    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async setGitHubSettings(patch: { repo?: string; branch?: string }): Promise<{ repo: string; branch: string }> {
    await this.ensureLoaded();
    if (patch.repo !== undefined) this.state.githubRepo = patch.repo.trim();
    if (patch.branch !== undefined) this.state.githubBranch = patch.branch.trim() || 'main';
    await this.persist();
    return { repo: this.state.githubRepo, branch: this.state.githubBranch };
  }

  async applyGitHubPullData(data: {
    roots: RootEntry[];
    words: WordEntry[];
    transcripts?: TranscriptRecording[];
    attestations?: Attestation[];
    speakers?: SpeakerProfile[];
    igt?: IgtGloss[];
    entryMeta?: EntryAcademicMeta[];
  }): Promise<{ roots: number; words: number; meta: StudioMeta }> {
    await this.ensureLoaded();
    this.pushUndo('Pull from Private GitHub Backup');
    this.state.roots = data.roots;
    this.state.words = data.words;
    if (Array.isArray(data.transcripts)) this.state.transcripts = data.transcripts;
    if (Array.isArray(data.attestations)) this.state.attestations = data.attestations;
    if (Array.isArray(data.speakers)) this.state.speakers = data.speakers;
    if (Array.isArray(data.igt)) this.state.igt = data.igt;
    if (Array.isArray(data.entryMeta)) this.state.entryMeta = data.entryMeta;
    this.syncSpeakersFromCorpus();
    await this.persist();
    return { roots: data.roots.length, words: data.words.length, meta: this.getMeta() };
  }
}

export const localStore = new LocalStudioStore();
