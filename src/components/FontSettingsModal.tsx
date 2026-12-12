import { useEffect, useState } from 'react';
import { RotateCcw, Type, X } from 'lucide-react';
import {
  ARABIC_FONT_OPTIONS,
  DEFAULT_FONT_PREFS,
  HEBREW_FONT_OPTIONS,
  LATIN_FONT_OPTIONS,
  SYRIAC_FONT_OPTIONS,
  UI_FONT_OPTIONS,
  preloadAllSelectableFonts,
  type FontOption,
  type FontPreferences,
} from '../lib/fontPrefs';

interface FontSettingsModalProps {
  open: boolean;
  prefs: FontPreferences;
  onChange: (next: FontPreferences) => void;
  onClose: () => void;
}

const DEFAULT_PREVIEW_SAMPLE =
  'axni gə-Naġada · č̣ā́l · ə́lha mante · bēt-sēfer · šəmmāne · ṭāwa · ṣāle\nבֵּית סֵפֶר · בְּעֶזְרַת הַשֵּׁם · אז ה-əlha mante, בעזרת השם\nبَيْت كِتَاب · كُردستان  |  ܠܸܫܵܢܵܐ ܕܝܼܕܲܢ';

function FontPickerField({
  label,
  hint,
  value,
  options,
  previewText,
  previewDir,
  onSelect,
}: {
  label: string;
  hint: string;
  value: string;
  options: FontOption[];
  previewText: string;
  previewDir?: 'ltr' | 'rtl';
  onSelect: (id: string) => void;
}) {
  const active = options.find((o) => o.id === value) || options[0];
  return (
    <div className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#14171A] space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div>
          <div className="text-xs font-semibold text-[#171614] dark:text-[#ECEEEB]">{label}</div>
          <div className="text-[10.5px] text-[#6C6960] dark:text-[#8E959E]">{hint}</div>
        </div>
        {active.isSil && (
          <span className="px-1.5 py-0.5 rounded bg-[#0F5C6E]/12 dark:bg-[#38BDF8]/15 text-[#0F5C6E] dark:text-[#38BDF8] text-[10px] font-semibold shrink-0">
            SIL
          </span>
        )}
      </div>
      <select
        value={value}
        onChange={(e) => onSelect(e.target.value)}
        className="w-full h-8 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171A1E] text-xs text-[#171614] dark:text-[#ECEEEB] focus:border-[#0F5C6E] focus:outline-none"
      >
        {options.map((opt) => (
          <option key={opt.id} value={opt.id}>
            {opt.label} — {opt.note}
          </option>
        ))}
      </select>
      <div
        dir={previewDir || 'ltr'}
        style={{ fontFamily: `${active.cssFamily}, 'Charis SIL', sans-serif` }}
        className={`px-2 py-1.5 rounded bg-white dark:bg-[#111315] border border-[#ECEAE2] dark:border-[#22272E] text-[14px] leading-snug text-[#171614] dark:text-[#ECEEEB] ${
          previewDir === 'rtl' ? 'text-right' : 'text-left'
        }`}
      >
        {previewText}
      </div>
    </div>
  );
}

export function FontSettingsModal({ open, prefs, onChange, onClose }: FontSettingsModalProps) {
  const [sampleText, setSampleText] = useState(DEFAULT_PREVIEW_SAMPLE);

  useEffect(() => {
    if (open) {
      preloadAllSelectableFonts();
    }
  }, [open]);

  if (!open) return null;

  const update = (patch: Partial<FontPreferences>) => {
    onChange({ ...prefs, ...patch });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-3"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-2xl max-h-[90vh] bg-white dark:bg-[#16191D] border border-[#D8D4C8] dark:border-[#2C323B] rounded-lg shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2">
            <Type className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8]" />
            <div>
              <h2 className="text-sm font-semibold text-[#171614] dark:text-white">
                Fonts & Script Typography
              </h2>
              <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                Choose separate fonts for the app UI and for each language script (applies to all text & text boxes).
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => onChange({ ...DEFAULT_FONT_PREFS })}
              title="Reset to recommended defaults"
              className="h-7 px-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] text-[11px] inline-flex items-center gap-1 cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> Reset
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-7 w-7 rounded border border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E] inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {/* Section 1: UI Font */}
          <div className="space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0F5C6E] dark:text-[#38BDF8]">
              1. App Interface (UI Chrome)
            </div>
            <FontPickerField
              label="Interface Font"
              hint="Navigation tabs, buttons, menus, sidebar labels, and dialog headings"
              value={prefs.uiFont}
              options={UI_FONT_OPTIONS}
              previewText="Words · Roots · Transcripts · Chat · Staging · Save Changes"
              onSelect={(uiFont) => update({ uiFont })}
            />
          </div>

          {/* Section 2: Language / Corpus Text Fonts */}
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#0F5C6E] dark:text-[#38BDF8]">
                2. Language & Corpus Text (Displays + Text Boxes)
              </div>
              <div className="inline-flex items-center gap-1 text-[11px]">
                <span className="text-[#6C6960] dark:text-[#8E959E]">Text size:</span>
                {[
                  { label: '95%', val: 0.95 },
                  { label: '100%', val: 1 },
                  { label: '105%', val: 1.05 },
                  { label: '112%', val: 1.12 },
                  { label: '120%', val: 1.2 },
                ].map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => update({ langScale: s.val })}
                    className={`h-6 px-1.5 rounded border text-[10.5px] cursor-pointer ${
                      Math.abs(prefs.langScale - s.val) < 0.01
                        ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white font-semibold'
                        : 'border-[#D8D4C8] dark:border-[#2C323B] hover:border-[#0F5C6E]'
                    }`}
                  >
                    {s.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <FontPickerField
                label="Latin / Lishan Didan (SIL)"
                hint="All Latin, IPA & stacked combining diacritics (bundled offline)"
                value={prefs.latinFont}
                options={LATIN_FONT_OPTIONS}
                previewText="axni gə-Naġada · č̣ā́l · ə́lha · bēt-sēfer · ṭāwa · ṣāle"
                onSelect={(latinFont) => update({ latinFont })}
              />

              <FontPickerField
                label="Hebrew (עברית)"
                hint="Hebrew translations, transcriptions & niqqud"
                value={prefs.hebrewFont}
                options={HEBREW_FONT_OPTIONS}
                previewText="בֵּית סֵפֶר · בְּעֶזְרַת הַשֵּׁם · נני ג'אן מרגלית"
                previewDir="rtl"
                onSelect={(hebrewFont) => update({ hebrewFont })}
              />

              <FontPickerField
                label="Arabic / Kurdish / Persian (العربية)"
                hint="Arabic, Persian, and Sorani Kurdish script & harakat"
                value={prefs.arabicFont}
                options={ARABIC_FONT_OPTIONS}
                previewText="بَيْت كِتَاب · كُردستان · نقده"
                previewDir="rtl"
                onSelect={(arabicFont) => update({ arabicFont })}
              />

              <FontPickerField
                label="Syriac / Aramaic (ܣܘܪܝܝܐ)"
                hint="East Syriac (Swadaya), Estrangela, or Serto script"
                value={prefs.syriacFont}
                options={SYRIAC_FONT_OPTIONS}
                previewText="ܠܸܫܵܢܵܐ ܕܝܼܕܲܢ · ܫܠܵܡܵܐ ܥܲܠܲܘܟ݂ܘܿܢ"
                previewDir="rtl"
                onSelect={(syriacFont) => update({ syriacFont })}
              />
            </div>
          </div>

          {/* Live Combined Multilingual Input Test */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6C6960] dark:text-[#8E959E]">
              Live Combined Text Box Test (Type or Test Any Diacritic)
            </div>
            <textarea
              dir="auto"
              rows={3}
              value={sampleText}
              onChange={(e) => setSampleText(e.target.value)}
              className="font-lang w-full px-3 py-2 rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#111315] text-[15px] leading-relaxed text-[#171614] dark:text-[#ECEEEB] focus:border-[#0F5C6E] focus:outline-none"
            />
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[#E4E1D8] dark:border-[#252A30] flex items-center justify-between text-[11px] text-[#6C6960] dark:text-[#8E959E] shrink-0">
          <span>Saved automatically in this browser. SIL fonts work 100% offline.</span>
          <button
            type="button"
            onClick={onClose}
            className="h-7 px-3 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white text-xs font-medium cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
