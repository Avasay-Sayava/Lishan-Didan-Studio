import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import type {
  AILogEntry,
  AIProviderId,
  AIProviderStatus,
  AISettings,
  TimestampedSegmentResult,
  WordBoundaryMatch,
  WordTiming,
} from '../shared/types.js';
import { foldForSearch } from './yaml.js';

interface ProviderMeta {
  id: AIProviderId;
  label: string;
  envVar: string;
  defaultModel: string;
  endpoint?: string;
  modelsEndpoint?: string;
  supportsAudio: boolean;
  anonymousAllowed?: boolean;
  description: string;
}

export const PROVIDERS: Record<AIProviderId, ProviderMeta> = {
  gemini: {
    id: 'gemini',
    label: 'Google Gemini',
    envVar: 'GEMINI_API_KEY',
    defaultModel: 'gemini-4-hydrogen',
    supportsAudio: true,
    description: 'Primary structured JSON glossing (gemini-4-hydrogen) & audio transcription (gemini-3.5-transcribe).',
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    envVar: 'GROQ_API_KEY',
    defaultModel: 'llama-3.3-70b-versatile',
    endpoint: 'https://api.groq.com/openai/v1/chat/completions',
    modelsEndpoint: 'https://api.groq.com/openai/v1/models',
    supportsAudio: true,
    description: 'Fast Whisper audio transcription/alignment (whisper-large-v3) & Llama text models.',
  },
  zai: {
    id: 'zai',
    label: 'Z.ai',
    envVar: 'ZAI_API_KEY',
    defaultModel: 'glm-4.7-flash',
    endpoint: 'https://api.z.ai/api/paas/v4/chat/completions',
    modelsEndpoint: 'https://api.z.ai/api/paas/v4/models',
    supportsAudio: false,
    description: 'GLM-4.7-Flash OpenAI-compatible text translation & glossing.',
  },
  siliconflow: {
    id: 'siliconflow',
    label: 'SiliconFlow',
    envVar: 'SILICONFLOW_API_KEY',
    defaultModel: 'Qwen/Qwen3-8B',
    endpoint: 'https://api.siliconflow.cn/v1/chat/completions',
    modelsEndpoint: 'https://api.siliconflow.cn/v1/models',
    supportsAudio: false,
    description: 'OpenAI-compatible Qwen3 / DeepSeek inference API.',
  },
  modelscope: {
    id: 'modelscope',
    label: 'ModelScope',
    envVar: 'MODELSCOPE_API_KEY',
    defaultModel: 'Qwen/Qwen3.5-35B-A3B',
    endpoint: 'https://api-inference.modelscope.cn/v1/chat/completions',
    modelsEndpoint: 'https://api-inference.modelscope.cn/v1/models',
    supportsAudio: false,
    description: 'ModelScope free inference endpoint (Qwen3.5-35B-A3B).',
  },
  kilo: {
    id: 'kilo',
    label: 'Kilo Gateway',
    envVar: 'KILO_API_KEY',
    defaultModel: 'kilo-auto/free',
    endpoint: 'https://ai-gateway.kilo.ai/api/v1/chat/completions',
    modelsEndpoint: 'https://ai-gateway.kilo.ai/api/v1/models',
    supportsAudio: false,
    anonymousAllowed: true,
    description: 'Kilo free route; supports API key or opt-in anonymous route.',
  },
};

const ALL_PROVIDER_IDS: AIProviderId[] = ['gemini', 'groq', 'zai', 'siliconflow', 'modelscope', 'kilo'];

export function getDefaultAISettings(): AISettings {
  return {
    providerOrder: [...ALL_PROVIDER_IDS],
    audioProvider: 'gemini',
    audioModel: 'gemini-3.5-transcribe',
    providers: {
      gemini: { enabled: true, model: PROVIDERS.gemini.defaultModel },
      groq: { enabled: true, model: PROVIDERS.groq.defaultModel },
      zai: { enabled: true, model: PROVIDERS.zai.defaultModel },
      siliconflow: { enabled: false, model: PROVIDERS.siliconflow.defaultModel },
      modelscope: { enabled: false, model: PROVIDERS.modelscope.defaultModel },
      kilo: { enabled: false, model: PROVIDERS.kilo.defaultModel, anonymousEnabled: false },
    },
  };
}

// Stateless in-memory server defaults (no disk DB; client can also pass settings override)
let serverAiSettings: AISettings = getDefaultAISettings();

export function saveAISettings(next: Partial<AISettings>): AISettings {
  const base = serverAiSettings;
  const order = Array.isArray(next.providerOrder)
    ? (next.providerOrder.filter((id): id is AIProviderId => id in PROVIDERS) as AIProviderId[])
    : base.providerOrder;
  const fullOrder = Array.from(new Set([...order, ...ALL_PROVIDER_IDS]));
  const mergedProviders = { ...base.providers };
  if (next.providers) {
    for (const id of ALL_PROVIDER_IDS) {
      if (next.providers[id]) {
        mergedProviders[id] = {
          enabled: Boolean(next.providers[id].enabled),
          model: String(next.providers[id].model || PROVIDERS[id].defaultModel),
          anonymousEnabled: Boolean(next.providers[id].anonymousEnabled),
        };
      }
    }
  }
  serverAiSettings = {
    providerOrder: fullOrder,
    audioProvider: next.audioProvider === 'groq' ? 'groq' : 'gemini',
    audioModel: String(next.audioModel || base.audioModel || 'gemini-3.5-transcribe'),
    providers: mergedProviders,
  };
  return serverAiSettings;
}

const keyCursor: Record<string, number> = {};
const keyCooldownUntil = new Map<string, number>();
const modelCache = new Map<AIProviderId, { fetchedAt: number; models: string[] }>();

// In-memory circular AI activity log (strictly stateless RAM, never logs API keys)
const MAX_AI_LOGS = 150;
const aiLogs: AILogEntry[] = [];

export function recordAILog(entry: Omit<AILogEntry, 'id' | 'ts'>): AILogEntry {
  const rec: AILogEntry = {
    id: `log_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    ts: new Date().toISOString(),
    ...entry,
  };
  aiLogs.unshift(rec);
  if (aiLogs.length > MAX_AI_LOGS) aiLogs.length = MAX_AI_LOGS;

  // Echo every AI activity log directly to the Node.js server terminal
  const timeStr = rec.ts.slice(11, 19);
  const durStr = rec.durationMs !== undefined ? ` ${(rec.durationMs / 1000).toFixed(2)}s` : '';
  const slotStr = rec.keySlot ? ` [${rec.keySlot}]` : '';
  const modelStr = rec.model ? `/${rec.model}` : '';
  const labelStr = rec.label ? ` "${rec.label}"` : '';
  const detailStr = rec.detail ? ` — ${rec.detail}` : '';
  const line = `[${timeStr}] [AI:${rec.status.toUpperCase()}] ${rec.task} ${rec.provider}${modelStr}${slotStr}${labelStr}${durStr}${detailStr}`;
  if (rec.status === 'error') {
    console.error(line);
  } else {
    console.log(line);
  }

  return rec;
}

export function getAILogs(): AILogEntry[] {
  return [...aiLogs];
}

export function clearAILogs(): void {
  aiLogs.length = 0;
}

function splitKeyValues(raw: string): string[] {
  return raw
    .split(/[,;\r\n]+/)
    .map((s) => s.trim().replace(/^["']|["']$/g, '').trim())
    .filter((s) => s.length > 0 && !s.startsWith('MY_'));
}

export function getEnvKeys(envVar: string): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  const pushFrom = (raw?: string) => {
    if (!raw) return;
    for (const k of splitKeyValues(raw)) {
      if (!seen.has(k)) {
        seen.add(k);
        keys.push(k);
      }
    }
  };

  // 1. Primary and plural vars (e.g. GEMINI_API_KEY, GEMINI_API_KEYS)
  pushFrom(process.env[envVar]);
  pushFrom(process.env[`${envVar}S`]);

  // 2. Numbered or suffixed vars from the same source (e.g. GEMINI_API_KEY_1, GEMINI_API_KEY_2, GEMINI_API_KEY2, GEMINI_API_KEY_ALT)
  const suffixRe = new RegExp(`^${envVar}(?:_?\\d+|_[A-Z0-9]+)$`);
  const extraNames = Object.keys(process.env)
    .filter((name) => name !== envVar && name !== `${envVar}S` && suffixRe.test(name))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  for (const name of extraNames) {
    pushFrom(process.env[name]);
  }

  return keys;
}

function getOrderedKeysForAttempt(provider: AIProviderId): string[] {
  const keys = getEnvKeys(PROVIDERS[provider].envVar);
  if (keys.length <= 1) return keys;
  const start = (keyCursor[provider] ?? 0) % keys.length;
  keyCursor[provider] = (start + 1) % keys.length;
  const rotated = [...keys.slice(start), ...keys.slice(0, start)];
  const now = Date.now();
  const ready = rotated.filter((k) => (keyCooldownUntil.get(`${provider}:${k}`) ?? 0) <= now);
  const cooling = rotated.filter((k) => (keyCooldownUntil.get(`${provider}:${k}`) ?? 0) > now);
  return [...ready, ...cooling];
}

function isKeyRetryableError(err: unknown): { retry: boolean; cooldownMs: number } {
  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
  if (
    msg.includes('429') ||
    msg.includes('rate limit') ||
    msg.includes('quota') ||
    msg.includes('resource_exhausted') ||
    msg.includes('too many requests')
  ) {
    return { retry: true, cooldownMs: 65_000 };
  }
  if (
    msg.includes('401') ||
    msg.includes('403') ||
    msg.includes('invalid api key') ||
    msg.includes('api key not valid') ||
    msg.includes('permission_denied') ||
    msg.includes('unauthorized')
  ) {
    return { retry: true, cooldownMs: 5 * 60_000 };
  }
  if (msg.includes('500') || msg.includes('502') || msg.includes('503') || msg.includes('504') || msg.includes('overloaded')) {
    return { retry: true, cooldownMs: 15_000 };
  }
  return { retry: false, cooldownMs: 0 };
}

async function runWithKeyPool<T>(
  provider: AIProviderId,
  fn: (apiKey: string) => Promise<T>,
  allowAnonymous = false,
  logMeta?: { task?: string; model?: string; label?: string },
): Promise<T> {
  const allKeys = getEnvKeys(PROVIDERS[provider].envVar);
  const keys = getOrderedKeysForAttempt(provider);
  const task = logMeta?.task || 'ai_call';
  if (keys.length === 0) {
    if (allowAnonymous) {
      const started = Date.now();
      try {
        const res = await fn('');
        recordAILog({
          task,
          provider,
          model: logMeta?.model,
          keySlot: 'anon',
          label: logMeta?.label,
          status: 'ok',
          durationMs: Date.now() - started,
        });
        return res;
      } catch (err) {
        recordAILog({
          task,
          provider,
          model: logMeta?.model,
          keySlot: 'anon',
          label: logMeta?.label,
          status: 'error',
          durationMs: Date.now() - started,
          detail: err instanceof Error ? err.message.slice(0, 200) : String(err).slice(0, 200),
        });
        throw err;
      }
    }
    const errMsg = `${PROVIDERS[provider].label} (${PROVIDERS[provider].envVar}) is not configured`;
    recordAILog({
      task,
      provider,
      model: logMeta?.model,
      label: logMeta?.label,
      status: 'error',
      detail: errMsg,
    });
    throw new Error(errMsg);
  }

  let lastErr: unknown;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i];
    const origIdx = allKeys.indexOf(key);
    const keySlot = `key ${origIdx >= 0 ? origIdx + 1 : i + 1}/${allKeys.length}`;
    const started = Date.now();
    try {
      const result = await fn(key);
      recordAILog({
        task,
        provider,
        model: logMeta?.model,
        keySlot,
        label: logMeta?.label,
        status: 'ok',
        durationMs: Date.now() - started,
      });
      return result;
    } catch (err) {
      lastErr = err;
      const errMsg = err instanceof Error ? err.message : String(err);
      const { retry, cooldownMs } = isKeyRetryableError(err);
      if (cooldownMs > 0) {
        keyCooldownUntil.set(`${provider}:${key}`, Date.now() + cooldownMs);
      }
      const willRetryNextKey = retry && i < keys.length - 1;
      recordAILog({
        task,
        provider,
        model: logMeta?.model,
        keySlot,
        label: logMeta?.label,
        status: willRetryNextKey ? 'retry' : 'error',
        durationMs: Date.now() - started,
        detail: willRetryNextKey
          ? `Rotating key (${Math.round(cooldownMs / 1000)}s cooldown): ${errMsg.slice(0, 140)}`
          : errMsg.slice(0, 200),
      });
      if (!willRetryNextKey) {
        throw err;
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(`${PROVIDERS[provider].label} failed across all keys`);
}

function nextKey(provider: AIProviderId): string | null {
  const keys = getOrderedKeysForAttempt(provider);
  return keys[0] ?? null;
}

export function getProviderStatuses(override?: AISettings): { providers: AIProviderStatus[]; settings: AISettings } {
  const settings = override || serverAiSettings;
  const list: AIProviderStatus[] = settings.providerOrder.map((id) => {
    const meta = PROVIDERS[id];
    const keys = getEnvKeys(meta.envVar);
    const cfg = settings.providers[id] || { enabled: false, model: meta.defaultModel };
    const configured = keys.length > 0 || Boolean(meta.anonymousAllowed && cfg.anonymousEnabled);
    return {
      id,
      label: meta.label,
      configured,
      enabled: cfg.enabled,
      model: cfg.model || meta.defaultModel,
      defaultModel: meta.defaultModel,
      envVar: meta.envVar,
      keyCount: keys.length,
      supportsAudio: meta.supportsAudio,
      anonymousAllowed: meta.anonymousAllowed,
      anonymousEnabled: cfg.anonymousEnabled,
      description: meta.description,
    };
  });
  return { providers: list, settings };
}

export async function fetchProviderModels(providerId: AIProviderId, forceRefresh = false): Promise<string[]> {
  if (!(providerId in PROVIDERS)) {
    throw new Error(`Unknown AI provider: ${providerId}`);
  }
  const cached = modelCache.get(providerId);
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < 5 * 60 * 1000) {
    return cached.models;
  }

  const meta = PROVIDERS[providerId];
  let models: string[] = [meta.defaultModel];

  if (providerId === 'gemini') {
    models = ['gemini-4-hydrogen', 'gemini-3.5-transcribe', 'gemini-3.5-flash-lite'];
  } else if (meta.modelsEndpoint) {
    const key = nextKey(providerId);
    const canAnon = meta.anonymousAllowed && serverAiSettings.providers[providerId]?.anonymousEnabled;
    if (key || canAnon) {
      try {
        const headers: Record<string, string> = { Accept: 'application/json' };
        if (key) headers.Authorization = `Bearer ${key}`;
        const res = await fetch(meta.modelsEndpoint, { headers, signal: AbortSignal.timeout(8000) });
        if (res.ok) {
          const body = (await res.json()) as { data?: Array<{ id: string }> };
          const fetched = (body.data || []).map((m) => m.id).filter(Boolean);
          if (fetched.length > 0) {
            models = Array.from(new Set([meta.defaultModel, ...fetched])).slice(0, 80);
          }
        }
      } catch {
        // Keep defaults on transient network error
      }
    }
    if (providerId === 'groq') {
      models = Array.from(
        new Set([
          meta.defaultModel,
          'whisper-large-v3',
          'whisper-large-v3-turbo',
          'llama-3.1-8b-instant',
          ...models,
        ]),
      );
    }
  }

  modelCache.set(providerId, { fetchedAt: Date.now(), models });
  return models;
}

export function extractJsonFromText<T>(raw: string): T {
  const cleaned = raw
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```json\s*/gi, '')
    .replace(/```\s*/g, '')
    .trim();

  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const firstObj = cleaned.indexOf('{');
    const lastObj = cleaned.lastIndexOf('}');
    const firstArr = cleaned.indexOf('[');
    const lastArr = cleaned.lastIndexOf(']');

    if (firstObj !== -1 && lastObj > firstObj && (firstArr === -1 || firstObj < firstArr)) {
      return JSON.parse(cleaned.slice(firstObj, lastObj + 1)) as T;
    }
    if (firstArr !== -1 && lastArr > firstArr) {
      return JSON.parse(cleaned.slice(firstArr, lastArr + 1)) as T;
    }
    throw new Error('Model did not return valid JSON');
  }
}

// Stateless Naghada system prompt; accepts optional client-supplied few-shot samples from the caller's own local workspace
function buildNaghadaContextPrompt(fewShotContext?: string): string {
  const extra = fewShotContext && fewShotContext.trim()
    ? `\n\nSample attested Naghada entries from the user's current lexicon:\n${fewShotContext.slice(0, 2000)}`
    : '';

  return `You are an expert computational linguist specializing in **Naghada (Naqadeh / Solduz) Jewish Neo-Aramaic (Lishan Didan)** — specifically the Naghada dialect, NOT Urmia and NOT Christian NENA.
Orthography & Prosody rules:
- Use '+' before emphatic segments (e.g. +a, +r), '∅' for weak/zero radical, 'ə' for schwa, macrons ā ē ī ū ō, and consonants š č ž ṣ ṭ ġ/γ ḥ ʿ ʾ.
- Stress & Nuclear Stress: Default word stress in Naghada is word-final (ultimate). A grave accent (\`\\u0300\`, e.g. yālè / yālè) marks intonation-group **nuclear stress** — it is the EXACT SAME lexical word as yāle, NOT a different word or separate lemma. An acute accent (\`\\u0301\`) marks non-default stress. Always omit nuclear-stress grave accents from dictionary headwords/lemmas and match yālè to yāle.
- Respect Naghada features (e.g., axni/axnan 'we', ge/g- 'in', x-d-r 'become', annexed/construct forms, hyphenated clitics such as əm-rēši = əm + rēši).
- Keep Hebrew glosses concise and natural in modern Israeli Hebrew.${extra}`;
}

async function callGeminiText(
  prompt: string,
  model: string,
  expectJson: boolean,
  fewShotContext?: string,
  logMeta?: { task?: string; label?: string },
): Promise<string> {
  return runWithKeyPool(
    'gemini',
    async (apiKey) => {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const config: Record<string, unknown> = {
        systemInstruction: buildNaghadaContextPrompt(fewShotContext),
      };
      if (expectJson) {
        config.responseMimeType = 'application/json';
      }
      if (model === 'gemini-4-hydrogen') {
        config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
      }

      const resp = await ai.models.generateContent({
        model,
        contents: prompt,
        config,
      });
      return resp.text || '';
    },
    false,
    { task: logMeta?.task, model, label: logMeta?.label },
  );
}

async function callOpenAICompatible(
  providerId: AIProviderId,
  prompt: string,
  model: string,
  expectJson: boolean,
  settings: AISettings,
  fewShotContext?: string,
  logMeta?: { task?: string; label?: string },
): Promise<string> {
  const meta = PROVIDERS[providerId];
  const canAnon = Boolean(meta.anonymousAllowed && settings.providers[providerId]?.anonymousEnabled);
  if (!meta.endpoint) throw new Error(`${meta.label} has no text endpoint`);

  return runWithKeyPool(
    providerId,
    async (key) => {
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
      };
      if (key) headers.Authorization = `Bearer ${key}`;

      const body: Record<string, unknown> = {
        model,
        messages: [
          { role: 'system', content: buildNaghadaContextPrompt(fewShotContext) },
          { role: 'user', content: prompt },
        ],
      };
      if (expectJson) {
        body.response_format = { type: 'json_object' };
      }

      const res = await fetch(meta.endpoint!, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(45000),
      });

      if (!res.ok) {
        const errText = await res.text().catch(() => '');
        throw new Error(`${meta.label} HTTP ${res.status}: ${errText.slice(0, 220)}`);
      }

      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = json.choices?.[0]?.message?.content || '';
      if (!content) throw new Error(`${meta.label} returned empty response`);
      return content;
    },
    canAnon,
    { task: logMeta?.task, model, label: logMeta?.label },
  );
}

export async function runAITextTask<T = unknown>(options: {
  prompt: string;
  expectJson?: boolean;
  preferredProvider?: AIProviderId;
  fewShotContext?: string;
  task?: string;
  label?: string;
}): Promise<{ data: T; provider: AIProviderId; model: string }> {
  const { providers, settings } = getProviderStatuses();
  const ordered = options.preferredProvider
    ? [
        ...providers.filter((p) => p.id === options.preferredProvider),
        ...providers.filter((p) => p.id !== options.preferredProvider && p.enabled && p.configured),
      ]
    : providers.filter((p) => p.enabled && p.configured);

  if (ordered.length === 0) {
    throw new Error('No AI providers are enabled and configured. Check Secrets or Provider Settings.');
  }

  const logMeta = { task: options.task || 'text_task', label: options.label };
  const errors: string[] = [];
  for (const p of ordered) {
    const model = settings.providers[p.id]?.model || p.defaultModel;
    try {
      const raw =
        p.id === 'gemini'
          ? await callGeminiText(options.prompt, model, Boolean(options.expectJson), options.fewShotContext, logMeta)
          : await callOpenAICompatible(
              p.id,
              options.prompt,
              model,
              Boolean(options.expectJson),
              settings,
              options.fewShotContext,
              logMeta,
            );

      const data = options.expectJson ? extractJsonFromText<T>(raw) : (raw as unknown as T);
      return { data, provider: p.id, model };
    } catch (err) {
      errors.push(`${p.label}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  throw new Error(`All enabled AI providers failed: ${errors.join(' | ')}`);
}

// Split text into atomic word tokens, cutting between '-'s (e.g. "əm-rēši" -> ["əm", "rēši"])
// while skipping standalone dashes like " - " so punctuation never steals a word timestamp.
function splitTokensForStamping(text: string): string[] {
  const out: string[] = [];
  for (const raw of (text || '').split(/\s+/).filter(Boolean)) {
    if (/^[-–—]+$/.test(raw)) continue;
    const parts = raw.split('-').filter((p) => p.length > 0);
    if (parts.length > 1) {
      out.push(...parts);
    } else if (parts.length === 1) {
      out.push(parts[0]);
    }
  }
  return out;
}

// Expand any AI-returned word timing that contains internal '-' into proportional sub-word timings
function expandHyphenatedTimings(words: WordTiming[]): WordTiming[] {
  const out: WordTiming[] = [];
  for (const w of words) {
    const parts = (w.word || '').split('-').filter((p) => p.length > 0);
    if (parts.length <= 1) {
      out.push(w);
      continue;
    }
    const totalChars = Math.max(1, parts.reduce((acc, p) => acc + p.length, 0));
    const dur = Math.max(0.05, w.end - w.start);
    let cur = w.start;
    parts.forEach((part, idx) => {
      const share = dur * (part.length / totalChars);
      const s = Number(cur.toFixed(2));
      const e = idx === parts.length - 1 ? w.end : Number(Math.max(s + 0.04, cur + share).toFixed(2));
      cur += share;
      out.push({ word: part, start: s, end: e, confidence: w.confidence });
    });
  }
  return out;
}

// Fuzzy SequenceMatcher-style alignment mapping Whisper/AI word timestamps onto reference Naghada transcript words
function alignWordsToReference(whisperWords: WordTiming[], referenceText: string): WordTiming[] {
  const refTokens = splitTokensForStamping(referenceText);
  const expanded = expandHyphenatedTimings(whisperWords);
  if (refTokens.length === 0) return expanded;
  if (expanded.length === 0) return [];

  const norm = (s: string) => foldForSearch(s);
  const out: WordTiming[] = [];
  const ratio = expanded.length / refTokens.length;

  for (let i = 0; i < refTokens.length; i++) {
    const target = norm(refTokens[i]);
    const approx = Math.min(expanded.length - 1, Math.floor(i * ratio));
    let bestIdx = approx;
    let bestScore = -1;

    const winStart = Math.max(0, approx - 3);
    const winEnd = Math.min(expanded.length - 1, approx + 3);
    for (let j = winStart; j <= winEnd; j++) {
      const cand = norm(expanded[j].word);
      let score = 0;
      if (cand === target) score = 3;
      else if (cand.startsWith(target.slice(0, 2)) || target.startsWith(cand.slice(0, 2))) score = 1.5;
      else score = 1 / (1 + Math.abs(j - approx));
      if (score > bestScore) {
        bestScore = score;
        bestIdx = j;
      }
    }
    const w = expanded[bestIdx];
    out.push({
      word: refTokens[i],
      start: Number(w.start.toFixed(2)),
      end: Number(Math.max(w.end, w.start + 0.08).toFixed(2)),
      confidence: bestScore >= 3 ? 0.95 : 0.7,
    });
  }
  return out;
}

export async function transcribeOrAlignAudio(options: {
  audioBuffer: Buffer;
  mimeType: string;
  filename: string;
  referenceText?: string;
  provider?: 'gemini' | 'groq';
  model?: string;
  fewShotContext?: string;
  verifiedCalibrationContext?: string;
}): Promise<{
  provider: string;
  model: string;
  ld: string;
  en?: string;
  he?: string;
  words: WordTiming[];
}> {
  const provider = options.provider || serverAiSettings.audioProvider || 'gemini';

  if (provider === 'groq') {
    const model = options.model || 'whisper-large-v3';
    return runWithKeyPool(
      'groq',
      async (key) => {
        const form = new FormData();
        const blob = new Blob([new Uint8Array(options.audioBuffer)], { type: options.mimeType || 'audio/mpeg' });
        form.append('file', blob, options.filename || 'clip.mp3');
        form.append('model', model);
        form.append('response_format', 'verbose_json');
        form.append('timestamp_granularities[]', 'word');
        if (options.referenceText) {
          form.append('prompt', options.referenceText.slice(0, 400));
        }

        const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}` },
          body: form,
          signal: AbortSignal.timeout(90000),
        });
        if (!res.ok) {
          const txt = await res.text().catch(() => '');
          throw new Error(`Groq Whisper HTTP ${res.status}: ${txt.slice(0, 220)}`);
        }
        const json = (await res.json()) as {
          text?: string;
          words?: Array<{ word: string; start: number; end: number }>;
        };
        const rawWords: WordTiming[] = (json.words || []).map((w) => ({
          word: w.word,
          start: Number(w.start || 0),
          end: Number(w.end || 0),
        }));
        const aligned = options.referenceText
          ? alignWordsToReference(rawWords, options.referenceText)
          : rawWords;

        return {
          provider: 'groq',
          model,
          ld: options.referenceText || json.text || '',
          words: aligned,
        };
      },
      false,
      { task: 'transcribe', model, label: options.filename || 'clip.mp3' },
    );
  }

  // Gemini audio transcription / alignment with automatic key-pool failover
  const base64Audio = options.audioBuffer.toString('base64');
  const model = options.referenceText ? 'gemini-4-hydrogen' : options.model || 'gemini-3.5-transcribe';

  const prompt = options.referenceText
    ? `Listen carefully to this Naghada Jewish Neo-Aramaic (Lishan Didan) audio clip (speakers may code-switch with Hebrew or Persian).
Align the spoken audio to this reference transcript and estimate start/end seconds for each word.
CRITICAL: Transcribe ONLY what is actually spoken. Do NOT translate between Hebrew, Lishan Didan, and English, and do NOT generate translations.
Reference transcript:
${options.referenceText}

Return ONLY valid JSON:
{
  "ld": "cleaned verbatim transcript",
  "words": [{"word": "token", "start": 0.0, "end": 0.45}]
}`
    : `Transcribe this Naghada Jewish Neo-Aramaic (Lishan Didan) recording verbatim (note speakers may code-switch with Hebrew or Persian).
Use Naghada Latin transcription (ə, š, č, ž, ṣ, ṭ, ā, ē, ī, ō, ū, + for emphatic) for Lishan Didan words, keep spoken Hebrew words in Hebrew script, and mark uncertain words with [?].
CRITICAL: Transcribe ONLY what is spoken. Do NOT translate Hebrew into Lishan Didan or Lishan Didan into Hebrew/English, and do NOT include any translations.
Return ONLY valid JSON:
{
  "ld": "verbatim transcript",
  "words": [{"word": "token", "start": 0.0, "end": 0.45}]
}`;

  const combinedFewShot = [options.verifiedCalibrationContext, options.fewShotContext].filter(Boolean).join('\n\n');
  const config: Record<string, unknown> = {
    systemInstruction: buildNaghadaContextPrompt(combinedFewShot || undefined),
    responseMimeType: 'application/json',
  };
  if (model === 'gemini-4-hydrogen') {
    config.thinkingConfig = { thinkingLevel: ThinkingLevel.LOW };
  }

  return runWithKeyPool(
    'gemini',
    async (apiKey) => {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const resp = await ai.models.generateContent({
        model,
        contents: [
          {
            inlineData: {
              mimeType: options.mimeType || 'audio/mpeg',
              data: base64Audio,
            },
          },
          prompt,
        ],
        config,
      });

      const parsed = extractJsonFromText<{
        ld?: string;
        en?: string;
        he?: string;
        words?: WordTiming[];
      }>(resp.text || '{}');

      return {
        provider: 'gemini',
        model,
        ld: parsed.ld || options.referenceText || '',
        en: parsed.en,
        he: parsed.he,
        words: Array.isArray(parsed.words) ? parsed.words : [],
      };
    },
    false,
    { task: 'transcribe', model, label: options.filename || 'clip.mp3' },
  );
}

/**
 * AI-powered exact word utterance boundary locator.
 * Listens to a recording/voice-note clip and returns exact start/end seconds
 * for every occurrence of the requested Naghada Lishan Didan word or form.
 */
export async function locateWordInAudio(options: {
  audioBuffer: Buffer;
  mimeType: string;
  filename: string;
  targetWord: string;
  contextText?: string;
  meaningHe?: string;
  meaningEn?: string;
  durationSec?: number;
  provider?: 'gemini' | 'groq';
  fewShotContext?: string;
  verifiedCalibrationContext?: string;
}): Promise<{
  provider: string;
  model: string;
  matches: WordBoundaryMatch[];
  transcript?: string;
}> {
  const target = (options.targetWord || '').trim();
  if (!target) {
    throw new Error('Provide a target word to locate in the audio.');
  }

  const maxDur =
    typeof options.durationSec === 'number' && Number.isFinite(options.durationSec) && options.durationSec > 0
      ? options.durationSec
      : undefined;

  const sanitizeMatches = (raw: Array<Partial<WordBoundaryMatch>>): WordBoundaryMatch[] => {
    const out: WordBoundaryMatch[] = [];
    for (const m of raw) {
      let s = Number(m.startSec);
      let e = Number(m.endSec);
      if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
      s = Math.max(0, s);
      if (maxDur !== undefined) {
        s = Math.min(s, Math.max(0, maxDur - 0.08));
        e = Math.min(e, maxDur);
      }
      if (e <= s + 0.04) e = s + 0.35;
      if (maxDur !== undefined) e = Math.min(e, maxDur);
      out.push({
        startSec: Number(s.toFixed(2)),
        endSec: Number(e.toFixed(2)),
        confidence: Math.max(0, Math.min(1, Number(m.confidence ?? 0.8))),
        spokenForm: m.spokenForm ? String(m.spokenForm).trim() : undefined,
        note: m.note ? String(m.note).trim() : undefined,
      });
    }
    return out.sort((a, b) => a.startSec - b.startSec);
  };

  const preferredProvider = options.provider || serverAiSettings.audioProvider || 'gemini';
  const hasGemini = getEnvKeys(PROVIDERS.gemini.envVar).length > 0;
  const hasGroq = getEnvKeys(PROVIDERS.groq.envVar).length > 0;
  const chosenProvider: 'gemini' | 'groq' =
    preferredProvider === 'groq' && hasGroq ? 'groq' : hasGemini ? 'gemini' : hasGroq ? 'groq' : 'gemini';

  if (chosenProvider === 'groq') {
    const aligned = await transcribeOrAlignAudio({
      audioBuffer: options.audioBuffer,
      mimeType: options.mimeType,
      filename: options.filename,
      referenceText: options.contextText || target,
      provider: 'groq',
      fewShotContext: options.fewShotContext,
    });
    const foldedTarget = foldForSearch(target);
    const hits: WordBoundaryMatch[] = [];
    for (const w of aligned.words || []) {
      const fw = foldForSearch(w.word);
      if (!fw || !foldedTarget) continue;
      if (fw === foldedTarget || fw.includes(foldedTarget) || foldedTarget.includes(fw)) {
        hits.push({
          startSec: w.start,
          endSec: w.end,
          confidence: fw === foldedTarget ? 0.92 : 0.72,
          spokenForm: w.word,
          note: 'Matched via Whisper word timestamps',
        });
      }
    }
    return {
      provider: 'groq',
      model: aligned.model,
      matches: sanitizeMatches(hits),
      transcript: aligned.ld,
    };
  }

  // Primary: Gemini multimodal audio boundary detection (gemini-4-hydrogen)
  const base64Audio = options.audioBuffer.toString('base64');
  const model = 'gemini-4-hydrogen';

  const prompt = `Listen with extreme temporal precision to this Naghada Jewish Neo-Aramaic (Lishan Didan) audio recording${
    maxDur ? ` (total duration: ${maxDur.toFixed(2)} seconds)` : ''
  }.
Your job is to pinpoint the EXACT start time and end time (in seconds, with 0.01s decimal precision) where the speaker utters this target word/expression:
- Target word / root: "${target}"
${options.meaningHe ? `- Hebrew meaning: "${options.meaningHe}"` : ''}
${options.meaningEn ? `- English meaning: "${options.meaningEn}"` : ''}
${options.contextText ? `- Transcript / WhatsApp context: "${options.contextText}"` : ''}

Instructions:
1. Note that speakers often discuss the word in Hebrew first and then pronounce the Naghada Lishan Didan word once or twice (sometimes in singular & plural, or inside an example sentence).
2. Find EVERY distinct spoken occurrence of the target word (or its close inflected form) in the audio.
3. For each occurrence, give razor-tight, phonetically exact startSec and endSec boundaries covering ONLY the spoken target word itself: startSec MUST be at the exact acoustic onset of the first phoneme (NEVER 0.2s–0.5s early in silence or the end of the preceding word), and endSec MUST stop right as the final phoneme decays (never bleeding into the next word or trailing silence).
4. If the target word is a consonantal root (e.g. "x-b-q"), locate the inflected verb form(s) derived from that root.
5. Also include a concise "transcript" of what is heard in the clip.

Return ONLY valid JSON:
{
  "transcript": "brief transcript of what is spoken in the clip",
  "matches": [
    {
      "startSec": 1.24,
      "endSec": 1.92,
      "confidence": 0.94,
      "spokenForm": "exact spoken form heard",
      "note": "brief note e.g. clear isolated pronunciation / inside example sentence"
    }
  ]
}`;

  return runWithKeyPool(
    'gemini',
    async (apiKey) => {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const resp = await ai.models.generateContent({
        model,
        contents: [
          {
            inlineData: {
              mimeType: options.mimeType || 'audio/mpeg',
              data: base64Audio,
            },
          },
          prompt,
        ],
        config: {
          systemInstruction: buildNaghadaContextPrompt(
            [options.verifiedCalibrationContext, options.fewShotContext].filter(Boolean).join('\n\n') || undefined,
          ),
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
        },
      });

      const parsed = extractJsonFromText<{
        transcript?: string;
        matches?: Array<Partial<WordBoundaryMatch>>;
      }>(resp.text || '{}');

      return {
        provider: 'gemini',
        model,
        matches: sanitizeMatches(Array.isArray(parsed.matches) ? parsed.matches : []),
        transcript: parsed.transcript ? String(parsed.transcript).trim() : undefined,
      };
    },
    false,
    { task: 'locate_word', model, label: `${target} @ ${options.filename || 'clip'}` },
  );
}

/**
 * Forced-align / timestamp an EXISTING transcription (1 segment or an entire multi-segment
 * transcript) against its audio file WITHOUT overwriting the user's carefully transcribed
 * Naghada Lishan Didan text. Returns exact segment [start, end] + per-word [start, end].
 */
export async function timestampExistingTranscript(options: {
  audioBuffer: Buffer;
  mimeType: string;
  filename: string;
  segments: Array<{
    id: string;
    ld: string;
    start?: number;
    end?: number;
    anchors?: Array<{ word: string; start: number; end: number }>;
  }>;
  durationSec?: number;
  provider?: 'gemini' | 'groq';
  fewShotContext?: string;
  verifiedCalibrationContext?: string;
  lockedAnchors?: Array<{ segmentId: string; start: number; end: number; ld: string }>;
}): Promise<{
  provider: string;
  model: string;
  segments: TimestampedSegmentResult[];
}> {
  const validSegs = (options.segments || [])
    .map((s) => ({
      id: String(s.id || '').trim(),
      ld: String(s.ld || '').trim(),
      start: typeof s.start === 'number' && Number.isFinite(s.start) ? Math.max(0, s.start) : undefined,
      end: typeof s.end === 'number' && Number.isFinite(s.end) ? Math.max(0, s.end) : undefined,
      anchors: Array.isArray(s.anchors)
        ? s.anchors
            .filter(
              (a) =>
                a &&
                typeof a.word === 'string' &&
                a.word.trim().length > 0 &&
                typeof a.start === 'number' &&
                Number.isFinite(a.start) &&
                typeof a.end === 'number' &&
                Number.isFinite(a.end) &&
                a.end > a.start,
            )
            .map((a) => ({
              word: a.word.trim(),
              start: Math.max(0, Number(a.start.toFixed(2))),
              end: Math.max(0.05, Number(a.end.toFixed(2))),
            }))
            .sort((a, b) => a.start - b.start)
        : [],
    }))
    .filter((s) => s.id && s.ld);

  if (validSegs.length === 0) {
    throw new Error('Provide at least one segment with existing transcript text to timestamp.');
  }

  const maxDur =
    typeof options.durationSec === 'number' && Number.isFinite(options.durationSec) && options.durationSec > 0
      ? options.durationSec
      : undefined;

  const clampTime = (n: number): number => {
    const safe = Number.isFinite(n) ? Math.max(0, n) : 0;
    const capped = maxDur ? Math.min(maxDur, safe) : safe;
    return Number(capped.toFixed(2));
  };

  const sanitizeWordList = (rawWords: WordTiming[], segText: string, fallbackStart: number, fallbackEnd: number): WordTiming[] => {
    const refTokens = splitTokensForStamping(segText);
    const cleaned = expandHyphenatedTimings(
      (rawWords || [])
        .filter((w) => w && typeof w.word === 'string' && w.word.trim())
        .map((w) => {
          const s = clampTime(Number(w.start));
          const e = clampTime(Math.max(s + 0.05, Number(w.end)));
          return {
            word: w.word.trim(),
            start: s,
            end: e,
            confidence: typeof w.confidence === 'number' && Number.isFinite(w.confidence) ? Number(w.confidence.toFixed(2)) : 0.9,
          };
        }),
    );

    if (cleaned.length === refTokens.length) {
      // Preserve exact user spelling on every token while keeping AI's timestamps
      return cleaned.map((w, i) => ({ ...w, word: refTokens[i] }));
    }
    if (cleaned.length > 0) {
      return alignWordsToReference(cleaned, segText);
    }
    // Proportional fallback across segment span if model omitted word array
    const span = Math.max(0.2, fallbackEnd - fallbackStart);
    const totalChars = Math.max(1, refTokens.reduce((a, t) => a + t.length, 0));
    let cur = fallbackStart;
    return refTokens.map((tok, i) => {
      const share = span * (tok.length / totalChars);
      const s = clampTime(cur);
      const e = i === refTokens.length - 1 ? clampTime(Math.max(s + 0.05, fallbackEnd)) : clampTime(Math.max(s + 0.05, cur + share));
      cur += share;
      return { word: tok, start: s, end: e, confidence: 0.6 };
    });
  };

  const preferredProvider = options.provider || serverAiSettings.audioProvider || 'gemini';
  const hasGemini = getEnvKeys(PROVIDERS.gemini.envVar).length > 0;
  const hasGroq = getEnvKeys(PROVIDERS.groq.envVar).length > 0;
  const chosenProvider: 'gemini' | 'groq' =
    preferredProvider === 'groq' && hasGroq ? 'groq' : hasGemini ? 'gemini' : hasGroq ? 'groq' : 'gemini';

  if (chosenProvider === 'groq') {
    const fullRef = validSegs.map((s) => s.ld).join(' ');
    const aligned = await transcribeOrAlignAudio({
      audioBuffer: options.audioBuffer,
      mimeType: options.mimeType,
      filename: options.filename,
      referenceText: fullRef,
      provider: 'groq',
      fewShotContext: options.fewShotContext,
    });

    const allWords = aligned.words || [];
    let cursor = 0;
    const out: TimestampedSegmentResult[] = [];
    for (const seg of validSegs) {
      const count = splitTokensForStamping(seg.ld).length;
      const slice = allWords.slice(cursor, cursor + count);
      cursor += count;
      const start = slice.length ? clampTime(slice[0].start) : clampTime(seg.start ?? 0);
      const end = slice.length
        ? clampTime(Math.max(start + 0.1, slice[slice.length - 1].end))
        : clampTime(seg.end && seg.end > start ? seg.end : start + 1.5);
      out.push({
        id: seg.id,
        start,
        end,
        words: sanitizeWordList(slice, seg.ld, start, end),
      });
    }
    return { provider: 'groq', model: aligned.model, segments: out };
  }

  // Primary: Gemini multimodal forced alignment (gemini-4-hydrogen)
  const base64Audio = options.audioBuffer.toString('base64');
  const model = 'gemini-4-hydrogen';

  const segLines = validSegs
    .map((s, idx) => {
      const hint =
        s.start !== undefined && s.end !== undefined && s.end > s.start
          ? ` (approx window ${s.start.toFixed(2)}s–${s.end.toFixed(2)}s)`
          : '';
      const anchorLine =
        s.anchors.length > 0
          ? `\n   VERIFIED GROUND-TRUTH WORD CUTS (exact clock anchors for this segment): ${s.anchors
              .map((a) => `"${a.word}"=${a.start.toFixed(2)}s–${a.end.toFixed(2)}s`)
              .join(', ')}`
          : '';
      return `${idx + 1}. [id=${s.id}]${hint}: ${s.ld}${anchorLine}`;
    })
    .join('\n');

  const hasAnyAnchors = validSegs.some((s) => s.anchors.length > 0);

  const hasLockedSegAnchors = Array.isArray(options.lockedAnchors) && options.lockedAnchors.length > 0;
  const lockedBlock = hasLockedSegAnchors
    ? `\nLOCKED VERIFIED SEGMENTS IN THIS RECORDING (do NOT re-output these unless listed below; use their EXACT clock boundaries to anchor every unverified segment before, between, and after them):\n${options
        .lockedAnchors!.slice(0, 20)
        .map((a) => `  • [${a.start.toFixed(2)}s–${a.end.toFixed(2)}s] ${a.ld}`)
        .join('\n')}\n`
    : '';

  const prompt = `Listen carefully with precise timing to this Naghada Jewish Neo-Aramaic (Lishan Didan) audio recording${
    maxDur ? ` (total duration: ${maxDur.toFixed(2)}s)` : ''
  }.
Your task is FORCED ALIGNMENT (timestamping): align the EXISTING transcript segments below to the EXACT acoustic times each word is actually spoken in the audio.

CRITICAL RULES:
1. Do NOT rewrite, translate, or alter the spelling of the words in the existing transcript — keep every word token in each segment in the exact order given.
2. Keep hyphenated words together as ONE single word entry (e.g. "əm-rēši" or "g-bet-mədraš" stays ONE word entry with the full chain's start and end — do NOT split on '-'). Skip bracketed non-speech annotations like "[chatter]", "[laughter]", "[pause]", "[?]", and unwrap inline language tags like "{he: לבית ספר}" so only the actual spoken words ("לבית", "ספר") are timed.
3. Exact acoustic onset (NO DELAY): set each word's "start" at the VERY FIRST audible millisecond of that word's initial consonant or vowel onset — do NOT lag behind into the middle of the word or stressed vowel! Set "end" right when the word finishes sounding.
4.${
    hasAnyAnchors || hasLockedSegAnchors
      ? ` VERIFIED HARD CLOCK ANCHORS: where "VERIFIED GROUND-TRUTH WORD CUTS" or "LOCKED VERIFIED SEGMENTS" are provided, those timestamps were manually verified on the waveform. You MUST lock to their exact [start, end] clock and calibrate every word before, between, and after them strictly to that same clock so there is zero delay or drift!`
      : ` Measure exact timestamps directly from the audio timing — do not drift late as the sentence progresses.`
  }
5. Any "(approx window ...)" bracket is only a rough search hint — measure exact timestamps strictly from the actual audio timing and verified cuts.
6. For each segment id, output accurate "start" and "end" times in seconds (0.01s precision) AND a "words" array with exact {"word", "start", "end"} for every space-separated spoken word token (keeping hyphenated chains intact as one token, ignoring [...] tags and {lang:} wrappers) in that segment.
7. Timestamps must be monotonically non-decreasing within each segment and stay within the audio duration.
${lockedBlock}
Existing transcript segments to timestamp:
${segLines}

Return ONLY valid JSON:
{
  "segments": [
    {
      "id": "segment_id",
      "start": 0.42,
      "end": 3.18,
      "words": [
        {"word": "exact_token", "start": 0.42, "end": 0.89}
      ]
    }
  ]
}`;

  return runWithKeyPool(
    'gemini',
    async (apiKey) => {
      const ai = new GoogleGenAI({
        apiKey,
        httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
      });

      const resp = await ai.models.generateContent({
        model,
        contents: [
          {
            inlineData: {
              mimeType: options.mimeType || 'audio/mpeg',
              data: base64Audio,
            },
          },
          prompt,
        ],
        config: {
          systemInstruction: buildNaghadaContextPrompt(
            [options.verifiedCalibrationContext, options.fewShotContext].filter(Boolean).join('\n\n') || undefined,
          ),
          responseMimeType: 'application/json',
          thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
        },
      });

      const parsed = extractJsonFromText<{
        segments?: Array<{
          id?: string;
          start?: number;
          end?: number;
          words?: WordTiming[];
        }>;
      }>(resp.text || '{}');

      const byId = new Map((parsed.segments || []).map((s) => [String(s.id || '').trim(), s]));
      const out: TimestampedSegmentResult[] = validSegs.map((orig, idx) => {
        const hit = byId.get(orig.id) || (parsed.segments || [])[idx];
        const rawWords = Array.isArray(hit?.words) ? hit.words : [];
        const rawStart =
          typeof hit?.start === 'number' && Number.isFinite(hit.start)
            ? hit.start
            : rawWords.length
              ? Number(rawWords[0].start || 0)
              : orig.start ?? 0;
        const start = clampTime(rawStart);
        const rawEnd =
          typeof hit?.end === 'number' && Number.isFinite(hit.end)
            ? hit.end
            : rawWords.length
              ? Number(rawWords[rawWords.length - 1].end || start + 1)
              : orig.end && orig.end > start
                ? orig.end
                : start + 1.5;
        const end = clampTime(Math.max(start + 0.1, rawEnd));
        const words = sanitizeWordList(rawWords, orig.ld, start, end);
        const finalStart = words.length ? Math.min(start, words[0].start) : start;
        const finalEnd = words.length ? Math.max(end, words[words.length - 1].end) : end;
        return {
          id: orig.id,
          start: clampTime(finalStart),
          end: clampTime(Math.max(finalStart + 0.1, finalEnd)),
          words,
        };
      });

      return { provider: 'gemini', model, segments: out };
    },
    false,
    {
      task: 'timestamp_transcript',
      model,
      label: `${validSegs.length} seg(s) @ ${options.filename || 'clip'}`,
    },
  );
}

