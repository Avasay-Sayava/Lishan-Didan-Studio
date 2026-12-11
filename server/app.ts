import 'dotenv/config';
import express, { type Express } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import multer from 'multer';
import type {
  AIProviderId,
  AISettings,
  IgtToken,
} from '../shared/types.js';
import {
  fetchProviderModels,
  getProviderStatuses,
  runAITextTask,
  saveAISettings,
  transcribeOrAlignAudio,
} from './ai.js';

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

  app.get('/api/ai/models/:provider', async (req, res) => {
    try {
      const provider = req.params.provider as AIProviderId;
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
      const result = await runAITextTask({ expectJson: true, preferredProvider, fewShotContext, prompt });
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
      });
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  return app;
}
