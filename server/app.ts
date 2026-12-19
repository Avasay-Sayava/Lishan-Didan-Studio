import 'dotenv/config';
import express, { type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type {
  AIProviderId,
  AISettings,
  IgtToken,
  TerminalCategory,
  TerminalMessage,
} from '../shared/types.js';
import {
  clearAILogs,
  fetchProviderModels,
  getAILogs,
  getProviderStatuses,
  locateWordInAudio,
  runAITextTask,
  saveAISettings,
  timestampExistingTranscript,
  transcribeOrAlignAudio,
} from './ai.js';

// In-memory terminal activity buffer (RAM-only, echoed to Node.js stdout/stderr)
const MAX_TERMINAL_LOGS = 400;
const serverTerminalLogs: TerminalMessage[] = [];

function pushServerTerminalLog(entry: Omit<TerminalMessage, 'id' | 'ts'> & { id?: string; ts?: string }): TerminalMessage {
  const rec: TerminalMessage = {
    id: entry.id || `term_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ts: entry.ts || new Date().toISOString(),
    category: entry.category || 'message',
    level: entry.level || 'info',
    source: entry.source || 'studio',
    message: String(entry.message || '').slice(0, 2000),
    detail: entry.detail ? String(entry.detail).slice(0, 2000) : undefined,
  };
  serverTerminalLogs.unshift(rec);
  if (serverTerminalLogs.length > MAX_TERMINAL_LOGS) serverTerminalLogs.length = MAX_TERMINAL_LOGS;

  const t = rec.ts.slice(11, 19);
  const tag = `[${t}] [${rec.category.toUpperCase()}/${rec.level.toUpperCase()}] (${rec.source}) ${rec.message}${
    rec.detail ? ` — ${rec.detail}` : ''
  }`;
  if (rec.level === 'error') {
    console.error(tag);
  } else if (rec.level === 'warn') {
    console.warn(tag);
  } else {
    console.log(tag);
  }
  return rec;
}

// In-memory upload buffer ONLY — never writes private user audio to the shared server disk!
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 45 * 1024 * 1024 },
});

function walkRelativeFiles(rootDir: string, relPrefix = ''): string[] {
  if (!fs.existsSync(rootDir)) return [];
  const out: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    const full = path.join(rootDir, entry.name);
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      out.push(...walkRelativeFiles(full, rel));
    } else if (entry.isFile()) {
      out.push(rel);
    }
  }
  return out;
}

const ALLOWED_SEED_FILES = new Set(['seed/wordnet_antonyms.json']);
const PRIVATE_EXT_RE = /\.(yaml|yml|mp3|wav|m4a|ogg|opus|webm|eaf|lift|sqlite|db)$/i;

export function scanPublicAndSeedPrivacy(): { clean: boolean; unexpected: string[] } {
  const unexpected: string[] = [];
  const publicDir = path.resolve(process.cwd(), 'public');
  const seedDir = path.resolve(process.cwd(), 'seed');
  const dataDir = path.resolve(process.cwd(), 'data');

  for (const rel of walkRelativeFiles(publicDir, 'public')) {
    if (PRIVATE_EXT_RE.test(rel) || rel.includes('/aistudio/') || /transcript|words|roots|grandma/i.test(rel)) {
      unexpected.push(rel);
    }
  }
  for (const rel of walkRelativeFiles(seedDir, 'seed')) {
    if (!ALLOWED_SEED_FILES.has(rel)) {
      unexpected.push(rel);
    }
  }
  for (const rel of walkRelativeFiles(dataDir, 'data')) {
    if (!rel.endsWith('.gitkeep')) {
      unexpected.push(rel);
    }
  }
  return { clean: unexpected.length === 0, unexpected };
}

// Split a Naghada sentence into atomic lexical tokens, separating hyphenated clitics (e.g. əm-rēši -> ['əm', 'rēši'])
function splitNaghadaSentenceTokens(sentence: string): string[] {
  const out: string[] = [];
  for (const raw of (sentence || '').trim().split(/\s+/)) {
    const cleanWord = raw.replace(/^[.,;:!?()"'«»״׳[\]{}]+|[.,;:!?()"'«»״׳[\]{}]+$/g, '');
    if (!cleanWord) continue;
    const parts = cleanWord.split('-').map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1) {
      out.push(...parts);
    } else {
      out.push(cleanWord);
    }
  }
  return out;
}

function isLoopbackHost(hostHeader: string | undefined): boolean {
  const host = (hostHeader || '').split(':')[0].toLowerCase().trim();
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host === '::1';
}

export function isLocalAiAllowed(req: express.Request): boolean {
  if (process.env.DISABLE_SERVER_AI === 'true') return false;
  if (process.env.RENDER || process.env.VERCEL || process.env.NETLIFY || process.env.FLY_APP_NAME) {
    return false;
  }
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_LOCAL_AI !== 'true') {
    if (!isLoopbackHost(req.hostname || req.headers.host)) {
      return false;
    }
  }
  return true;
}

/**
 * Shared 100% stateless Express application factory for local desktop use.
 *
 * - Data: User's browser IndexedDB + optional private Google Drive Vault
 * - API Keys: Strictly local (.env on your computer, loopback-only)
 * - Studio: Public GitHub repository (tool only, zero user records on server)
 */
export function createApiApp(): Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '30mb' }));

  // Baseline security headers compatible with standalone PWA and iframe previews
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // ---- Health Check ----
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, stateless: true, localOnlyAi: true });
  });

  // ---- Privacy Bundle & Stateless Server Self-Audit ----
  app.get('/api/privacy/bundle-check', (_req, res) => {
    const scan = scanPublicAndSeedPrivacy();
    res.json({
      publicBundleClean: scan.clean,
      unexpectedPublicFiles: scan.unexpected,
      serverStateless: true,
    });
  });

  // ---- Open-source Princeton WordNet Antonyms dictionary (non-private reference asset) ----
  app.get('/api/wordnet-antonyms', (_req, res) => {
    const file = path.resolve(process.cwd(), 'seed', 'wordnet_antonyms.json');
    if (!fs.existsSync(file)) {
      res.json({});
      return;
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(file);
  });

  // ---- Local-Only Multi-Provider AI Proxy (Keys strictly in local .env) ----
  app.get('/api/ai/providers', (req, res) => {
    if (!isLocalAiAllowed(req)) {
      res.json({ aiEnabled: false, localOnly: true, providers: [], settings: null });
      return;
    }
    res.json({ aiEnabled: true, localOnly: true, ...getProviderStatuses() });
  });

  app.use('/api/ai', (req, res, next) => {
    if (!isLocalAiAllowed(req)) {
      res.status(403).json({ error: 'AI endpoints are local-only and disabled on hosted deployments.' });
      return;
    }
    next();
  });

  app.put('/api/ai/settings', (req, res) => {
    const saved = saveAISettings((req.body || {}) as Partial<AISettings>);
    res.json({ aiEnabled: true, localOnly: true, ...getProviderStatuses(saved), settings: saved });
  });

  app.get('/api/ai/logs', (_req, res) => {
    res.json({ logs: getAILogs() });
  });

  app.delete('/api/ai/logs', (_req, res) => {
    clearAILogs();
    res.json({ ok: true, logs: [] });
  });

  app.get('/api/ai/models/:provider', async (req, res) => {
    try {
      const provider = String(req.params.provider) as AIProviderId;
      const refresh = req.query.refresh === '1';
      const models = await fetchProviderModels(provider, refresh);
      res.json({ provider, models });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/gloss-token', async (req, res) => {
    try {
      const { token, contextLd, contextHe, contextEn, preferredProvider, fewShotContext } = (req.body || {}) as {
        token: string;
        contextLd?: string;
        contextHe?: string;
        contextEn?: string;
        preferredProvider?: AIProviderId;
        fewShotContext?: string;
      };
      const result = await runAITextTask<{
        lemma: string;
        pos: string;
        gender?: string;
        meaning_en: string;
        meaning_he: string;
        rootGuess?: string;
        patternGuess?: string;
        morphologyNote: string;
      }>({
        expectJson: true,
        preferredProvider,
        fewShotContext,
        task: 'gloss_token',
        label: token,
        prompt: `Analyze this Naghada Jewish Neo-Aramaic (Lishan Didan) token in context:
Token: "${token}"
Sentence (LD): "${contextLd || ''}"
Hebrew context: "${contextHe || ''}"
English context: "${contextEn || ''}"

Return JSON:
{
  "lemma": "dictionary headword form in Naghada orthography",
  "pos": "noun|verb|adjective|adverb|preposition|pronoun|particle|conjunction|numeral|interjection|expression",
  "gender": "masculine|feminine|common or empty",
  "meaning_en": "concise English gloss",
  "meaning_he": "concise Hebrew gloss",
  "rootGuess": "consonantal root e.g. k-t-b if applicable else empty",
  "patternGuess": "morphological pattern if applicable else empty",
  "morphologyNote": "brief note on inflection/clitic/form (e.g. plural form, 1p past, prefix g-)"
}`,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Leipzig 4-Tier Interlinear Glossing (IGT) AI auto-drafter (hyphen-aware: əm-rēši -> əm + rēši)
  app.post('/api/ai/gloss-igt', async (req, res) => {
    try {
      const { ld, en, he, preferredProvider, knownHints, fewShotContext } = (req.body || {}) as {
        ld: string;
        en?: string;
        he?: string;
        preferredProvider?: AIProviderId;
        knownHints?: unknown[];
        fewShotContext?: string;
      };
      const surfaceTokens = splitNaghadaSentenceTokens(ld || '');

      const result = await runAITextTask<{
        tokens: IgtToken[];
        freeEn: string;
        freeHe: string;
      }>({
        expectJson: true,
        preferredProvider,
        fewShotContext,
        task: 'gloss_igt',
        label: (ld || '').slice(0, 40),
        prompt: `Produce a Leipzig Glossing Rules 4-tier interlinear morpheme-by-morpheme gloss (IGT) for this Naghada Jewish Neo-Aramaic (Lishán Didán) utterance.
Sentence (LD): "${ld || ''}"
Existing English translation (if any): "${en || ''}"
Existing Hebrew translation (if any): "${he || ''}"
Pre-split word tokens (hyphenated clitics like əm-rēši are ALREADY split into separate words): ${JSON.stringify(surfaceTokens)}
Known glossary hits from Naghada lexicon: ${JSON.stringify(knownHints || [])}

Use standard Leipzig abbreviations in SMALL CAPS / UPPERCASE (e.g. 1SG, 2SG.M, 3PL, PST, PRS, IND, IRR, IMP, COP, NEG, GEN, POSS.1SG, PL, F, M, PREP, CONJ, DEM).
Keep one entry in "tokens" for each surface token in order. Include "entryId" if it matches a known glossary hit.
Return JSON ONLY:
{
  "tokens": [
    { "surface": "əm", "morphemes": "əm", "gloss": "from", "entryId": "w0001" },
    { "surface": "rēši", "morphemes": "rēš-i", "gloss": "head-POSS.1SG", "entryId": "w0002" }
  ],
  "freeEn": "idiomatic English free translation",
  "freeHe": "idiomatic Hebrew free translation"
}`,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/autofill-entry', async (req, res) => {
    try {
      const { entryType, draft, preferredProvider, fewShotContext } = (req.body || {}) as {
        entryType: 'word' | 'root';
        draft: Record<string, unknown>;
        preferredProvider?: AIProviderId;
        fewShotContext?: string;
      };
      const prompt =
        entryType === 'word'
          ? `Given this partial Naghada Lishan Didan word entry, suggest missing fields without overwriting already filled facts.
Current draft: ${JSON.stringify(draft)}
Return JSON:
{
  "pos": "noun|adjective|adverb|preposition|pronoun|particle|conjunction|numeral|interjection|quantifier|expression",
  "gender": "masculine|feminine|common or empty",
  "pattern": "optional pattern",
  "from": "optional etymology e.g. Persian, Kurdish, Hebrew, Arabic, Aramaic",
  "plural": "optional plural form",
  "meaning_en": "English gloss",
  "meaning_he": "Hebrew gloss",
  "example_ld": "short natural Naghada example sentence",
  "example_en": "English translation",
  "example_he": "Hebrew translation"
}`
          : `Given this partial Naghada Lishan Didan verbal root entry, suggest missing stem I bases and meanings.
Current draft: ${JSON.stringify(draft)}
Return JSON:
{
  "from": "optional etymology",
  "realis": "realis base",
  "irrealis": "irrealis base",
  "past": "past base",
  "imperative": "imperative base",
  "transitivity": "transitive|intransitive",
  "telicity": "telic|atelic or empty if transitive",
  "meaning_en": "English gloss starting with 'to ...'",
  "meaning_he": "Hebrew infinitive gloss"
}`;
      const result = await runAITextTask({
        expectJson: true,
        preferredProvider,
        fewShotContext,
        task: 'autofill',
        label: String(draft?.word || draft?.root || entryType),
        prompt,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/translate-segment', async (req, res) => {
    try {
      const { ld, en, he, preferredProvider, fewShotContext } = (req.body || {}) as {
        ld: string;
        en?: string;
        he?: string;
        preferredProvider?: AIProviderId;
        fewShotContext?: string;
      };
      const result = await runAITextTask<{ en: string; he: string }>({
        expectJson: true,
        preferredProvider,
        fewShotContext,
        task: 'translate',
        label: (ld || '').slice(0, 40),
        prompt: `Translate this Naghada Jewish Neo-Aramaic (Lishan Didan) transcript segment naturally into English and Hebrew.
Naghada LD: "${ld || ''}"
Existing English (if any): "${en || ''}"
Existing Hebrew (if any): "${he || ''}"

Return JSON ONLY:
{ "en": "English translation", "he": "Hebrew translation" }`,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post('/api/ai/enrich-candidate', async (req, res) => {
    try {
      const { word, meaning_en, meaning_he, source_quote, preferredProvider, fewShotContext } = (req.body || {}) as {
        word: string;
        meaning_en?: string;
        meaning_he?: string;
        source_quote?: string;
        preferredProvider?: AIProviderId;
        fewShotContext?: string;
      };
      const result = await runAITextTask<{
        word: string;
        pos: string;
        gender?: string;
        meaning_en: string;
        meaning_he: string;
        notes?: string;
      }>({
        expectJson: true,
        preferredProvider,
        fewShotContext,
        task: 'enrich',
        label: word,
        prompt: `Clean and classify this Naghada Jewish Neo-Aramaic candidate extracted from a family chat or field note.
Word/Phrase: "${word || ''}"
Existing EN: "${meaning_en || ''}"
Existing HE: "${meaning_he || ''}"
Quote: "${source_quote || ''}"

Return JSON ONLY:
{
  "word": "cleaned Naghada Latin spelling",
  "pos": "noun|verb|adjective|adverb|preposition|pronoun|particle|conjunction|numeral|interjection|expression",
  "gender": "masculine|feminine|common or empty",
  "meaning_en": "concise English gloss",
  "meaning_he": "concise Hebrew gloss",
  "notes": "optional brief etymology or usage note"
}`,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Full WhatsApp chat + linked voice-note transcript linguistic analyzer -> Staging candidates
  app.post('/api/ai/analyze-chat-chunk', async (req, res) => {
    try {
      const { messages, existingHeadwords, monthLabel, preferredProvider, fewShotContext } = (req.body || {}) as {
        messages: Array<{
          id: string;
          date: string;
          time: string;
          sender: string;
          text: string;
          audioFilename?: string;
          transcriptLd?: string;
          transcriptEn?: string;
          transcriptHe?: string;
        }>;
        existingHeadwords?: string[];
        monthLabel?: string;
        preferredProvider?: AIProviderId;
        fewShotContext?: string;
      };

      if (!Array.isArray(messages) || messages.length === 0) {
        res.status(400).json({ error: 'Provide at least one chat message to analyze.' });
        return;
      }

      const formattedChat = messages
        .map((m) => {
          const parts = [`[${m.id}] ${m.date} ${m.time} · ${m.sender}: ${m.text || ''}`];
          if (m.transcriptLd) {
            parts.push(
              `  ↳ Voice note (${m.audioFilename || 'audio'}) LD: ${m.transcriptLd}${
                m.transcriptHe ? ` | HE: ${m.transcriptHe}` : ''
              }${m.transcriptEn ? ` | EN: ${m.transcriptEn}` : ''}`,
            );
          } else if (m.audioFilename) {
            parts.push(`  ↳ Voice note attached: ${m.audioFilename} (untranscribed)`);
          }
          return parts.join('\n');
        })
        .join('\n');

      const knownList = Array.isArray(existingHeadwords) ? existingHeadwords.slice(0, 250).join(', ') : '';

      const result = await runAITextTask<{
        candidates: Array<{
          word: string;
          entryType?: 'word' | 'root';
          pos?: string;
          gender?: string;
          plural?: string;
          rootGuess?: string;
          meaning_en?: string;
          meaning_he?: string;
          notes?: string;
          quote?: string;
          confidence?: number;
          messageId?: string;
        }>;
      }>({
        expectJson: true,
        preferredProvider,
        fewShotContext,
        task: 'analyze_chat',
        label: monthLabel || `${messages.length} msgs`,
        prompt: `Analyze this family WhatsApp fieldwork conversation (including any attached voice-note transcripts) about Naghada Jewish Neo-Aramaic (Lishan Didan).
Extract EVERY genuine Naghada Lishan Didan lexical item, verb/root, plural/inflected form, idiom, or expression discussed, elicited, translated, or attested in these messages.

Rules:
- Read multi-message Q&A threads carefully (e.g. someone asks in Hebrew "איך אומרים...?" and another message or voice note gives the Naghada Lishan Didan word/phrase).
- Also extract Naghada Lishan Didan words appearing inside Hebrew/English sentences or voice-note transcripts.
- Normalize spelling to Naghada Latin orthography (+ for emphatic, ə for schwa, ā ē ī ū ō, š č ž ṣ ṭ ġ/γ ḥ ʿ ʾ) whenever clear; if only written in Hebrew script in the chat, transliterate to Naghada Latin in "word" and keep the Hebrew spelling in "notes".
- DO NOT extract pure Modern Hebrew / English chatter words that are not Naghada Lishan Didan, and DO NOT extract filenames, URLs, emojis, or people's names.
- Prefer skipping headwords already in this sample of the glossary unless a distinct new sense or form is discussed: ${knownList || '(none)'}
- Return an empty "candidates" array if no Naghada linguistic items appear in this chunk.

Conversation window (${monthLabel || 'WhatsApp'}):
${formattedChat}

Return ONLY valid JSON:
{
  "candidates": [
    {
      "word": "Naghada Latin headword or consonantal root (e.g. bēsa or k-t-b)",
      "entryType": "word",
      "pos": "noun|verb|adjective|adverb|preposition|pronoun|particle|conjunction|numeral|interjection|expression",
      "gender": "masculine|feminine|common or empty",
      "plural": "plural form if mentioned else empty",
      "rootGuess": "consonantal root e.g. k-t-b if applicable else empty",
      "meaning_en": "concise English gloss",
      "meaning_he": "concise Hebrew gloss",
      "notes": "brief linguistic/speaker/dialect note",
      "quote": "short exact excerpt from the message(s)",
      "confidence": 0.9,
      "messageId": "the [id] of the primary message"
    }
  ]
}`,
      });

      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stateless RAM-only audio transcription / alignment (audio buffer is discarded after response)
  app.post('/api/ai/transcribe', upload.single('audio'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Attach an audio file to transcribe or align.' });
        return;
      }

      const result = await transcribeOrAlignAudio({
        audioBuffer: req.file.buffer,
        mimeType: req.file.mimetype || 'audio/mpeg',
        filename: req.file.originalname || 'clip.mp3',
        referenceText: req.body?.referenceText ? String(req.body.referenceText) : undefined,
        provider: req.body?.provider === 'groq' ? 'groq' : 'gemini',
        model: req.body?.model ? String(req.body.model) : undefined,
        fewShotContext: req.body?.fewShotContext ? String(req.body.fewShotContext) : undefined,
        verifiedCalibrationContext: req.body?.verifiedCalibrationContext
          ? String(req.body.verifiedCalibrationContext)
          : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stateless RAM-only AI word utterance boundary locator (finds exact startSec/endSec of a word in audio)
  app.post('/api/ai/locate-word', upload.single('audio'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Attach an audio clip to locate word boundaries.' });
        return;
      }
      const targetWord = req.body?.targetWord ? String(req.body.targetWord).trim() : '';
      if (!targetWord) {
        res.status(400).json({ error: 'Provide targetWord to locate.' });
        return;
      }
      const durationSec = req.body?.durationSec ? Number(req.body.durationSec) : undefined;
      const result = await locateWordInAudio({
        audioBuffer: req.file.buffer,
        mimeType: req.file.mimetype || 'audio/mpeg',
        filename: req.file.originalname || 'clip.mp3',
        targetWord,
        contextText: req.body?.contextText ? String(req.body.contextText) : undefined,
        meaningHe: req.body?.meaningHe ? String(req.body.meaningHe) : undefined,
        meaningEn: req.body?.meaningEn ? String(req.body.meaningEn) : undefined,
        durationSec: Number.isFinite(durationSec) ? durationSec : undefined,
        provider: req.body?.provider === 'groq' ? 'groq' : 'gemini',
        fewShotContext: req.body?.fewShotContext ? String(req.body.fewShotContext) : undefined,
        verifiedCalibrationContext: req.body?.verifiedCalibrationContext
          ? String(req.body.verifiedCalibrationContext)
          : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Stateless RAM-only AI forced-alignment timestamper for EXISTING transcriptions
  app.post('/api/ai/timestamp-transcript', upload.single('audio'), async (req, res) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Attach an audio file to timestamp the existing transcription.' });
        return;
      }
      let segments: Array<{
        id: string;
        ld: string;
        start?: number;
        end?: number;
        anchors?: Array<{ word: string; start: number; end: number }>;
      }> = [];
      if (req.body?.segments) {
        try {
          const parsed = typeof req.body.segments === 'string' ? JSON.parse(req.body.segments) : req.body.segments;
          if (Array.isArray(parsed)) segments = parsed;
        } catch {
          res.status(400).json({ error: 'Invalid segments JSON payload.' });
          return;
        }
      }
      if (!segments.length) {
        res.status(400).json({ error: 'Provide at least one segment with existing transcript text.' });
        return;
      }
      let lockedAnchors: Array<{ segmentId: string; start: number; end: number; ld: string }> | undefined;
      if (req.body?.lockedAnchors) {
        try {
          const parsedAnchors =
            typeof req.body.lockedAnchors === 'string'
              ? JSON.parse(req.body.lockedAnchors)
              : req.body.lockedAnchors;
          if (Array.isArray(parsedAnchors)) lockedAnchors = parsedAnchors;
        } catch {
          // ignore malformed optional anchors
        }
      }
      const durationSec = req.body?.durationSec ? Number(req.body.durationSec) : undefined;
      const result = await timestampExistingTranscript({
        audioBuffer: req.file.buffer,
        mimeType: req.file.mimetype || 'audio/mpeg',
        filename: req.file.originalname || 'clip.mp3',
        segments,
        durationSec: Number.isFinite(durationSec) ? durationSec : undefined,
        provider: req.body?.provider === 'groq' ? 'groq' : 'gemini',
        fewShotContext: req.body?.fewShotContext ? String(req.body.fewShotContext) : undefined,
        verifiedCalibrationContext: req.body?.verifiedCalibrationContext
          ? String(req.body.verifiedCalibrationContext)
          : undefined,
        lockedAnchors,
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // Live Studio Terminal endpoints (echoes messages to Node.js terminal + serves in-app Terminal)
  app.post('/api/terminal/log', (req, res) => {
    const body = (req.body || {}) as {
      category?: TerminalCategory;
      level?: 'info' | 'ok' | 'warn' | 'error';
      source?: string;
      message?: string;
      detail?: string;
    };
    if (!body.message || !String(body.message).trim()) {
      res.status(400).json({ error: 'message is required' });
      return;
    }
    const allowedCats: TerminalCategory[] = ['message', 'ai', 'sync', 'job', 'audio', 'edit', 'error'];
    const allowedLevels = ['info', 'ok', 'warn', 'error'] as const;
    const category: TerminalCategory = allowedCats.includes(body.category as TerminalCategory)
      ? (body.category as TerminalCategory)
      : 'message';
    const level = allowedLevels.includes(body.level as (typeof allowedLevels)[number])
      ? (body.level as 'info' | 'ok' | 'warn' | 'error')
      : 'info';
    const entry = pushServerTerminalLog({
      category,
      level,
      source: String(body.source || 'studio').slice(0, 60),
      message: String(body.message).trim(),
      detail: body.detail ? String(body.detail).trim() : undefined,
    });
    res.json({ ok: true, entry });
  });

  app.get('/api/terminal/logs', (_req, res) => {
    res.json({ logs: [...serverTerminalLogs], aiLogs: getAILogs() });
  });

  app.delete('/api/terminal/logs', (_req, res) => {
    serverTerminalLogs.length = 0;
    res.json({ ok: true });
  });

  return app;
}

