import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, RefreshCw, X } from 'lucide-react';
import type { AIProviderId, AIProviderStatus, AISettings } from '../../shared/types';
import { api } from '../lib/api';

interface AIProvidersDrawerProps {
  open: boolean;
  onClose: () => void;
  providers: AIProviderStatus[];
  settings: AISettings;
  onUpdated: (data: { providers: AIProviderStatus[]; settings: AISettings }) => void;
  onNotify: (msg: string, tone?: 'info' | 'error') => void;
}

export function AIProvidersDrawer({
  open,
  onClose,
  providers,
  settings,
  onUpdated,
  onNotify,
}: AIProvidersDrawerProps) {
  const [draft, setDraft] = useState<AISettings>(settings);
  const [modelsByProvider, setModelsByProvider] = useState<Record<string, string[]>>({});
  const [loadingModels, setLoadingModels] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings, open]);

  if (!open) return null;

  const fetchModels = async (id: AIProviderId, refresh = false) => {
    setLoadingModels(id);
    try {
      const res = await api.aiModels(id, refresh);
      setModelsByProvider((prev) => ({ ...prev, [id]: res.models }));
    } catch (err) {
      onNotify(err instanceof Error ? err.message : `Could not fetch ${id} models`, 'error');
    } finally {
      setLoadingModels(null);
    }
  };

  const moveOrder = (id: AIProviderId, dir: -1 | 1) => {
    const arr = [...draft.providerOrder];
    const idx = arr.indexOf(id);
    const swap = idx + dir;
    if (idx === -1 || swap < 0 || swap >= arr.length) return;
    [arr[idx], arr[swap]] = [arr[swap], arr[idx]];
    setDraft({ ...draft, providerOrder: arr });
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await api.saveAISettings(draft);
      onUpdated(res);
      onNotify('Saved multi-provider AI routing & model settings');
      onClose();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Could not save AI settings', 'error');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/45 flex justify-end">
      <div className="w-full max-w-lg h-full bg-white dark:bg-[#15181C] border-l border-[#D8D4C8] dark:border-[#2C323B] flex flex-col shadow-xl">
        <div className="px-4 py-3 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold">Local AI Providers &amp; Key Rotation</h2>
            <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
              Keys live in local <code className="font-mono">.env</code>. Add multiple keys per source via{' '}
              <code className="font-mono">KEY=k1,k2</code> or <code className="font-mono">KEY_1</code>,{' '}
              <code className="font-mono">KEY_2</code> for automatic rotation &amp; 429 failover.
            </p>
          </div>
          <button type="button" onClick={onClose} className="p-1 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {/* Audio Transcription Provider */}
          <div className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-1.5 text-xs">
            <div className="font-semibold">Default Audio Transcription & Alignment Engine</div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={draft.audioProvider}
                onChange={(e) => {
                  const p = e.target.value as 'gemini' | 'groq';
                  setDraft({
                    ...draft,
                    audioProvider: p,
                    audioModel: p === 'groq' ? 'whisper-large-v3' : 'gemini-3.5-transcribe',
                  });
                }}
                className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#181B20]"
              >
                <option value="gemini">Google Gemini (Audio)</option>
                <option value="groq">Groq Whisper (Word Timestamps)</option>
              </select>
              <input
                value={draft.audioModel}
                onChange={(e) => setDraft({ ...draft, audioModel: e.target.value })}
                className="h-7 px-2 font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#181B20]"
              />
            </div>
          </div>

          {/* All 6 Text / JSON Providers */}
          {draft.providerOrder.map((id, idx) => {
            const st = providers.find((p) => p.id === id);
            if (!st) return null;
            const cfg = draft.providers[id] || { enabled: false, model: st.defaultModel };
            const catalog = modelsByProvider[id] || [cfg.model || st.defaultModel, st.defaultModel];
            const uniqueModels = Array.from(new Set(catalog.filter(Boolean)));

            return (
              <div
                key={id}
                className="p-3 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-white dark:bg-[#181B20] space-y-2 text-xs"
              >
                <div className="flex items-start justify-between gap-2">
                  <label className="flex items-center gap-2 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={cfg.enabled}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          providers: {
                            ...draft.providers,
                            [id]: { ...cfg, enabled: e.target.checked },
                          },
                        })
                      }
                    />
                    <span>{st.label}</span>
                    <span
                      className={`font-mono text-[10.5px] font-normal ${
                        st.configured
                          ? 'text-[#0F5C6E] dark:text-[#38BDF8]'
                          : 'text-[#8A867C]'
                      }`}
                    >
                      {st.keyCount > 0
                        ? `${st.keyCount} key${st.keyCount > 1 ? 's' : ''} ready`
                        : st.anonymousAllowed && cfg.anonymousEnabled
                          ? 'anonymous route'
                          : `set ${st.envVar}`}
                    </span>
                  </label>

                  <div className="flex items-center gap-0.5">
                    <button
                      type="button"
                      disabled={idx === 0}
                      onClick={() => moveOrder(id, -1)}
                      className="p-1 rounded hover:bg-[#EFECE3] dark:hover:bg-[#252A32] disabled:opacity-30 cursor-pointer"
                      title="Move up priority"
                    >
                      <ArrowUp className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      disabled={idx === draft.providerOrder.length - 1}
                      onClick={() => moveOrder(id, 1)}
                      className="p-1 rounded hover:bg-[#EFECE3] dark:hover:bg-[#252A32] disabled:opacity-30 cursor-pointer"
                      title="Move down priority"
                    >
                      <ArrowDown className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">{st.description}</p>

                <div className="flex items-center gap-1.5">
                  <select
                    value={cfg.model}
                    onChange={(e) =>
                      setDraft({
                        ...draft,
                        providers: {
                          ...draft.providers,
                          [id]: { ...cfg, model: e.target.value },
                        },
                      })
                    }
                    className="h-7 px-2 font-mono text-[11px] rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] flex-1"
                  >
                    {uniqueModels.map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={() => void fetchModels(id, true)}
                    disabled={loadingModels === id}
                    className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] inline-flex items-center gap-1 text-[11px] cursor-pointer"
                    title="Fetch live models catalog"
                  >
                    <RefreshCw className={`w-3 h-3 ${loadingModels === id ? 'animate-spin' : ''}`} />
                    Models
                  </button>
                </div>

                {st.anonymousAllowed && (
                  <label className="flex items-center gap-1.5 text-[11px] text-[#57544C] dark:text-[#9CA3AF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(cfg.anonymousEnabled)}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          providers: {
                            ...draft.providers,
                            [id]: { ...cfg, anonymousEnabled: e.target.checked },
                          },
                        })
                      }
                    />
                    Opt-in Kilo anonymous free route (no KILO_API_KEY required)
                  </label>
                )}
              </div>
            );
          })}
        </div>

        <div className="px-4 py-3 border-t border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={save}
            disabled={saving}
            className="h-8 px-3.5 rounded bg-[#0F5C6E] text-white text-xs font-medium cursor-pointer"
          >
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
        </div>
      </div>
    </div>
  );
}
