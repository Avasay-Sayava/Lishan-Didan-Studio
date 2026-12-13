export type CfItem =
  | string
  | {
      id: string;
      relation?: 'synonym' | 'antonym' | string;
      one_way?: boolean;
      note?: string;
    };

export interface ExampleItem {
  lishan_didan?: string;
  meaning_en?: string;
  meaning_he?: string;
  speaker?: string;
  note?: string;
}

export interface PhraseItem {
  lishan_didan?: string;
  meaning_en?: string;
  meaning_he?: string;
  cf?: CfItem[];
}

export interface IdiomMeaning {
  id?: string;
  meaning_en?: string;
  meaning_he?: string;
  usage?: string | string[];
  cf?: CfItem[];
}

export interface IdiomItem {
  lishan_didan?: string;
  meaning_en?: string;
  meaning_he?: string;
  meanings?: IdiomMeaning[];
  cf?: CfItem[];
}

export interface RootMeaning {
  id: string;
  transitivity?: 'transitive' | 'intransitive' | string;
  telicity?: 'telic' | 'atelic' | string;
  meaning_en?: string;
  meaning_he?: string;
  usage?: string | string[];
  cf?: CfItem[];
}

export interface RootBases {
  realis?: string;
  irrealis?: string;
  past?: string;
  imperative?: string;
  [key: string]: string | undefined;
}

export interface RootStem {
  id: string;
  stem: string; // I, II, III, Q-I, Q-II, Q-III
  class?: string;
  pretendant?: string;
  transitivity?: string;
  telicity?: string;
  bases?: RootBases;
  meanings?: RootMeaning[];
  words?: string[];
  cf?: CfItem[];
  idioms?: IdiomItem[];
  phrases?: PhraseItem[];
  examples?: ExampleItem[];
}

export interface RootEntry {
  id: string;
  root: string;
  from?: string;
  cf?: CfItem[];
  stems: RootStem[];
  domains?: string[];
}

export interface WordForms {
  masculine_singular?: string | string[];
  feminine_singular?: string | string[];
  singular?: string | string[];
  plural?: string | string[];
  feminine_plural?: string | string[];
  construct?: string | string[];
  suffixed?: string | string[];
  prefix?: string | string[];
  annexed?: string | string[];
  vocative?: string | string[];
  variant?: string | string[];
  [key: string]: string | string[] | undefined;
}

export interface WordMeaning {
  id: string;
  pos?: string;
  gender?: string;
  number?: string;
  countability?: string;
  invariable?: boolean;
  case?: string;
  usage?: string | string[];
  meaning_en?: string;
  meaning_he?: string;
  cf?: CfItem[];
}

export interface WordEntry {
  id: string;
  word: string;
  pos?: string;
  gender?: string;
  number?: string;
  countability?: string;
  invariable?: boolean;
  case?: string;
  usage?: string | string[];
  root?: string;
  pattern?: string;
  from?: string;
  forms?: WordForms;
  meanings: WordMeaning[];
  cf?: CfItem[];
  derived?: string[];
  idioms?: IdiomItem[];
  phrases?: PhraseItem[];
  examples?: ExampleItem[];
  domains?: string[];
}

export type TargetSlotKind =
  | 'word_head'
  | 'word_form'
  | 'word_idiom'
  | 'root_base'
  | 'root_conjugated'
  | 'example';

export interface TargetSlot {
  kind: TargetSlotKind;
  entryId: string; // w#### or r####
  surface: string; // exact form text e.g. "axni"
  formKey?: string; // e.g. "plural", "feminine_singular", "construct"
  stemId?: string; // s####
  baseKey?: string; // realis/irrealis/past/imperative
  tense?: string; // past/perf/pres/irr/imp/ger
  morph?: string; // 1s, 1p, m_3s, etc.
}

export interface Attestation {
  id: string;
  target: TargetSlot;
  recordingId: string;
  segmentId?: string;
  audioUrl?: string; // local_audio:<filename>, drive:<fileId>, or browser object URL
  audioFilename?: string;
  driveFileId?: string;
  startSec: number;
  endSec: number;
  speaker: string;
  subdialect?: string;
  contextLd?: string;
  contextHe?: string;
  contextEn?: string;
  verified: boolean;
  createdAt: string;
}

export interface WordTiming {
  word: string;
  start: number;
  end: number;
  confidence?: number;
}

export interface WordBoundaryMatch {
  startSec: number;
  endSec: number;
  confidence: number;
  spokenForm?: string;
  note?: string;
}

export interface ActiveAttestationPlayback {
  attestation: Attestation;
  progress: number; // 0..1 within [startSec, endSec]
  currentSec: number;
  playing: boolean;
}

export interface TranscriptSegment {
  id: string;
  start: number;
  end: number;
  sender?: string;
  date?: string;
  audio_file?: string;
  audio_url?: string;
  local_filename?: string;
  driveFileId?: string;
  language?: string;
  kind?: 'speech' | 'chatter' | 'aside' | 'note';
  ld: string;
  en?: string;
  he?: string;
  words?: WordTiming[];
  notes?: string;
}

export interface TranscriptRecording {
  id: string;
  title: string;
  source?: string; // naghada, whatsapp, grandma_elicitation, etc.
  month?: string; // YYYY-MM for monthly WhatsApp transcripts
  speaker?: string;
  notes?: string;
  audio_url?: string;
  local_filename?: string;
  driveFileId?: string;
  duration?: number;
  segments: TranscriptSegment[];
}

export interface StagingContextMessage {
  date?: string;
  time?: string;
  sender?: string;
  body: string;
  audios?: string[];
  is_target?: boolean;
}

export interface StagingCandidate {
  id: string;
  word: string;
  normalizedWord?: string;
  entryType: 'word' | 'root';
  pos?: string;
  gender?: string;
  plural?: string;
  meaning_en?: string;
  meaning_he?: string;
  rootGuess?: string;
  notes?: string;
  source: 'whatsapp' | 'transcript' | 'manual' | 'elicitation';
  sourceType?: string; // qa, latin_hebrew, hebrew_pair, etc.
  sourceMeta?: string;
  date?: string;
  time?: string;
  sender?: string;
  rawLine?: string;
  alreadyInGlossary?: boolean;
  audios?: string[];
  context?: string[];
  contextMessages?: StagingContextMessage[];
  draftEntry?: Partial<WordEntry> & Partial<RootEntry> & Record<string, unknown>;
  confidence?: number;
  status: 'pending' | 'approved' | 'skipped' | 'dismissed';
  createdAt: string;
}

export interface WhatsAppMessage {
  id: string;
  index: number;
  date: string;
  month: string; // YYYY-MM or 'undated'
  year: number;
  time: string;
  sender: string;
  text: string;
  audioFilename?: string;
  recordingId?: string;
  segmentId?: string;
  analyzed?: boolean;
}

export type AIProviderId = 'gemini' | 'groq' | 'zai' | 'siliconflow' | 'modelscope' | 'kilo';

export interface AIProviderStatus {
  id: AIProviderId;
  label: string;
  configured: boolean;
  enabled: boolean;
  model: string;
  defaultModel: string;
  envVar: string;
  keyCount: number;
  supportsAudio: boolean;
  anonymousAllowed?: boolean;
  anonymousEnabled?: boolean;
  description: string;
}

export interface AISettings {
  providers: Record<
    AIProviderId,
    {
      enabled: boolean;
      model: string;
      anonymousEnabled?: boolean;
    }
  >;
  providerOrder: AIProviderId[];
  audioProvider: 'gemini' | 'groq';
  audioModel: string;
}

export interface BatchJobStatus {
  id: string;
  kind:
    | 'translate_segments'
    | 'enrich_staging'
    | 'fill_incomplete'
    | 'transcribe_clip'
    | 'transcribe_whatsapp'
    | 'analyze_chat';
  status: 'running' | 'paused' | 'completed' | 'cancelled' | 'error';
  total: number;
  completed: number;
  failed: number;
  currentLabel?: string;
  error?: string;
  startedAt: string;
  updatedAt: string;
}

export interface DetectorDuplicate {
  key: string;
  entryType: 'word' | 'root';
  entryA: { id: string; label: string; gloss: string };
  entryB: { id: string; label: string; gloss: string };
  reason: string;
  similarity: number;
}

export interface DetectorRootMatch {
  key: string;
  wordId: string;
  word: string;
  gloss: string;
  skeleton: string;
  candidates: Array<{
    rootId: string;
    root: string;
    stems: string[];
    gloss: string;
    score: number;
    patternGuess?: string;
  }>;
}

export interface DetectorCfGap {
  key: string;
  kind: 'asymmetric_cf' | 'wordnet_antonym' | 'broken_ref';
  sourceId: string;
  sourceLabel: string;
  targetId: string;
  targetLabel: string;
  relation?: string;
  detail: string;
}

export interface DetectorSchemaIssue {
  key: string;
  entryType: 'word' | 'root';
  entryId: string;
  label: string;
  field: string;
  severity: 'error' | 'warn';
  message: string;
}

export interface DetectorUnindexedToken {
  key: string;
  token: string;
  count: number;
  recordings: string[];
  sampleContext: string;
}

export interface DetectorReport {
  duplicates: DetectorDuplicate[];
  rootMatches: DetectorRootMatch[];
  cfGaps: DetectorCfGap[];
  schemaIssues: DetectorSchemaIssue[];
  unindexedTokens: DetectorUnindexedToken[];
  dismissedCount: number;
}

export interface ElicitationItem {
  id: string;
  category: 'uncertain_span' | 'zero_audio' | 'missing_form' | 'missing_base' | 'domain_gap';
  priority: 'high' | 'medium' | 'low';
  title: string;
  promptHe: string;
  promptEn: string;
  entryId?: string;
  targetSlot?: TargetSlot;
  recordingId?: string;
  segmentId?: string;
  startSec?: number;
  endSec?: number;
  contextLd?: string;
  domain?: string;
}

export interface GitHubSyncStatus {
  repo: string;
  branch: string;
  tokenConfigured: boolean;
  lastSyncedSha?: string;
  lastSyncedAt?: string;
  dirtyCount: number;
  autoPushEnabled: boolean;
}

export interface StudioMeta {
  dbEngine: string;
  dbPath: string;
  wordCount: number;
  rootCount: number;
  transcriptCount: number;
  attestationCount: number;
  stagingPendingCount: number;
  whatsappMessageCount?: number;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel?: string;
  github: GitHubSyncStatus;
}

export interface SurfaceMatch {
  entryType: 'word' | 'root';
  entryId: string;
  headword: string;
  slot: TargetSlot;
  glossEn: string;
  glossHe: string;
  pos?: string;
  attestationCount: number;
}

// ---- Privacy, Auth & Tool-Only Isolation ----
export interface AuthStatus {
  locked: boolean;
  needsClaim: boolean;
  authSource: 'env_secret' | 'claimed_hash' | 'unclaimed';
  authenticated: boolean;
}

export interface DriveUserInfo {
  uid: string;
  email: string;
  displayName: string;
  photoURL?: string;
}

export interface DriveVaultInfo {
  exists: boolean;
  folderId?: string;
  folderUrl?: string;
  modifiedTime?: string;
  curatedFileCount: number;
  audioFileCount: number;
  hasWorkbench: boolean;
}

export interface DriveSyncPlan {
  folderName: string;
  isNewVault: boolean;
  includeWorkbench: boolean;
  curatedFiles: string[];
  workbenchFiles: string[];
  audioUploads: Array<{ filename: string; bytes: number; mimeType: string }>;
  skippedUnchangedCount?: number;
}

export interface PrivacyStatus {
  publicBundleClean: boolean;
  unexpectedPublicFiles: string[];
  serverStateless: boolean;
  localCache: {
    wordCount: number;
    rootCount: number;
    transcriptCount: number;
    attestationCount: number;
    speakerCount: number;
    igtCount: number;
    stagingCount: number;
    whatsappMessageCount?: number;
    audioFileCount: number;
    audioBytes: number;
  };
}

// ---- Academic Documentary Linguistics Types ----
export type AccessTier = 'public' | 'academic' | 'family_private';

export interface SpeakerProfile {
  id: string;
  name: string;
  initials: string;
  role: string; // e.g. 'Elder / Primary Consultant', 'Documentarian / Grandchild', 'Community Speaker'
  birthYear?: string; // e.g. '1930s'
  originPlace: string; // e.g. 'Naghada (Naqadeh / Solduz)'
  dialectNotes?: string;
  consentStatus: 'recorded_verbal' | 'written' | 'family_archive_only' | 'pending';
  accessTier: AccessTier;
  notes?: string;
  updatedAt?: string;
}

export interface IgtToken {
  surface: string;
  morphemes: string;
  gloss: string;
  entryId?: string;
}

export interface IgtGloss {
  id: string; // `${recordingId}::${segmentId}`
  recordingId: string;
  segmentId: string;
  tokens: IgtToken[];
  freeEn: string;
  freeHe: string;
  verified: boolean;
  provider?: string;
  updatedAt: string;
}

export type EtymologyStratum =
  | 'Aramaic'
  | 'Kurdish'
  | 'Persian'
  | 'Azeri'
  | 'Hebrew'
  | 'Arabic'
  | 'Mixed'
  | 'Unknown';

export interface EntryAcademicMeta {
  entryId: string;
  ipaOverride?: string;
  dialectTags: string[]; // e.g. 'naghada_distinctive', 'velarized_plus', 'archaic', 'idiomatic', 'code_switch'
  etymologyStratum?: EtymologyStratum;
  semanticDomains: string[]; // SIL RWC / NENA domain IDs
  comparativeUrmia?: string;
  academicNote?: string;
  updatedAt?: string;
}

export interface CoverageDomainStat {
  id: string;
  code: string; // e.g. 'SIL 1', 'NENA-SHIB'
  name: string;
  nameHe: string;
  group: 'sil_rwc' | 'nena_diagnostic';
  documentedCount: number;
  attestedCount: number;
  targetCount: number;
  audioPct: number;
  missingConcepts: Array<{ en: string; he: string }>;
}

export interface CoverageReport {
  totalEntries: number;
  totalAttestedEntries: number;
  overallAudioPct: number;
  domains: CoverageDomainStat[];
}

export interface EntityRef {
  id: string;
  kind: 'word' | 'root' | 'stem' | 'meaning' | 'broken';
  label: string; // Naghada headword or root skeleton (e.g. k-t-b, āna)
  sublabel?: string; // e.g. "Stem II", "Sense 2"
  glossEn: string;
  glossHe: string;
  pos?: string;
  targetType: 'word' | 'root';
  targetId: string; // w#### or r#### to open in Glossary
  broken?: boolean;
}

export interface DriveSyncFileItem {
  key: string;
  label: string;
  group: 'audio' | 'curated' | 'cldf' | 'workbench';
  bytes?: number;
  status: 'pending' | 'uploading' | 'done' | 'error';
  error?: string;
}

export interface AILogEntry {
  id: string;
  ts: string;
  task: string;
  provider: AIProviderId | string;
  model?: string;
  keySlot?: string;
  label?: string;
  status: 'ok' | 'retry' | 'error';
  durationMs?: number;
  detail?: string;
}

export type TerminalCategory = 'message' | 'ai' | 'sync' | 'job' | 'audio' | 'edit' | 'error';

export interface TerminalMessage {
  id: string;
  ts: string;
  category: TerminalCategory;
  level: 'info' | 'ok' | 'warn' | 'error';
  source: string;
  message: string;
  detail?: string;
}

export interface TimestampedSegmentResult {
  id: string;
  start: number;
  end: number;
  words: WordTiming[];
}

