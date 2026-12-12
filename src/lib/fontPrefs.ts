export interface FontOption {
  id: string;
  label: string;
  cssFamily: string;
  note: string;
  isSil?: boolean;
  googleQuery?: string; // e.g. 'Frank+Ruhl+Libre:wght@400;500;700'
}

export interface FontPreferences {
  uiFont: string;
  latinFont: string;
  hebrewFont: string;
  arabicFont: string;
  syriacFont: string;
  langScale: number;
}

export const UI_FONT_OPTIONS: FontOption[] = [
  {
    id: 'Plus Jakarta Sans',
    label: 'Plus Jakarta Sans',
    cssFamily: "'Plus Jakarta Sans'",
    note: 'Clean modern UI sans',
    googleQuery: 'Plus+Jakarta+Sans:wght@400;500;600;700',
  },
  {
    id: 'Inter',
    label: 'Inter',
    cssFamily: "'Inter'",
    note: 'Neutral technical UI sans',
    googleQuery: 'Inter:wght@400;500;600;700',
  },
  {
    id: 'Andika SIL',
    label: 'Andika SIL',
    cssFamily: "'Andika SIL'",
    note: 'SIL humanist sans (local)',
    isSil: true,
  },
  {
    id: 'Charis SIL',
    label: 'Charis SIL',
    cssFamily: "'Charis SIL'",
    note: 'SIL classic serif (local)',
    isSil: true,
  },
  {
    id: 'Gentium Plus',
    label: 'Gentium Plus',
    cssFamily: "'Gentium Plus'",
    note: 'SIL academic serif (local)',
    isSil: true,
  },
  {
    id: 'System UI',
    label: 'System UI',
    cssFamily: 'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI"',
    note: 'OS native interface font',
  },
];

export const LATIN_FONT_OPTIONS: FontOption[] = [
  {
    id: 'Charis SIL',
    label: 'Charis SIL v7',
    cssFamily: "'Charis SIL'",
    note: 'SIL classic linguistic serif · full IPA & stacked diacritics',
    isSil: true,
  },
  {
    id: 'Gentium Plus',
    label: 'Gentium Plus v7',
    cssFamily: "'Gentium Plus'",
    note: 'SIL scholarly serif · full IPA & stacked diacritics',
    isSil: true,
  },
  {
    id: 'Andika SIL',
    label: 'Andika SIL v7',
    cssFamily: "'Andika SIL'",
    note: 'SIL clean linguistic sans · full IPA & stacked diacritics',
    isSil: true,
  },
  {
    id: 'Doulos SIL',
    label: 'Doulos SIL v7',
    cssFamily: "'Doulos SIL'",
    note: 'SIL IPA Times-style serif · full diacritics',
    isSil: true,
  },
  {
    id: 'Noto Serif',
    label: 'Noto Serif',
    cssFamily: "'Noto Serif'",
    note: 'Google Noto serif',
    googleQuery: 'Noto+Serif:ital,wght@0,400;0,600;0,700;1,400',
  },
  {
    id: 'Noto Sans',
    label: 'Noto Sans',
    cssFamily: "'Noto Sans'",
    note: 'Google Noto sans',
    googleQuery: 'Noto+Sans:ital,wght@0,400;0,600;0,700;1,400',
  },
];

export const HEBREW_FONT_OPTIONS: FontOption[] = [
  {
    id: 'Frank Ruhl Libre',
    label: 'Frank Ruhl Libre',
    cssFamily: "'Frank Ruhl Libre'",
    note: 'Classic Israeli book serif',
    googleQuery: 'Frank+Ruhl+Libre:wght@400;500;700',
  },
  {
    id: 'Noto Serif Hebrew',
    label: 'Noto Serif Hebrew',
    cssFamily: "'Noto Serif Hebrew'",
    note: 'Modern serif + crisp niqqud',
    googleQuery: 'Noto+Serif+Hebrew:wght@400;500;600;700',
  },
  {
    id: 'David Libre',
    label: 'David Libre',
    cssFamily: "'David Libre'",
    note: 'Traditional Hebrew dictionary serif',
    googleQuery: 'David+Libre:wght@400;500;700',
  },
  {
    id: 'Heebo',
    label: 'Heebo',
    cssFamily: "'Heebo'",
    note: 'Clean modern Hebrew sans',
    googleQuery: 'Heebo:wght@400;500;600;700',
  },
  {
    id: 'Assistant',
    label: 'Assistant',
    cssFamily: "'Assistant'",
    note: 'Light geometric Hebrew sans',
    googleQuery: 'Assistant:wght@400;600;700',
  },
  {
    id: 'Noto Sans Hebrew',
    label: 'Noto Sans Hebrew',
    cssFamily: "'Noto Sans Hebrew'",
    note: 'Modern sans + full niqqud',
    googleQuery: 'Noto+Sans+Hebrew:wght@400;500;600;700',
  },
];

export const ARABIC_FONT_OPTIONS: FontOption[] = [
  {
    id: 'Scheherazade New',
    label: 'Scheherazade New',
    cssFamily: "'Scheherazade New'",
    note: 'SIL traditional Naskh · Arabic, Kurdish, Persian',
    isSil: true,
    googleQuery: 'Scheherazade+New:wght@400;600;700',
  },
  {
    id: 'Lateef',
    label: 'Lateef',
    cssFamily: "'Lateef'",
    note: 'SIL clean Naskh · full harakat',
    isSil: true,
    googleQuery: 'Lateef:wght@400;600;700',
  },
  {
    id: 'Amiri',
    label: 'Amiri',
    cssFamily: "'Amiri'",
    note: 'Classical Arabic book Naskh',
    googleQuery: 'Amiri:ital,wght@0,400;0,700;1,400',
  },
  {
    id: 'Noto Naskh Arabic',
    label: 'Noto Naskh Arabic',
    cssFamily: "'Noto Naskh Arabic'",
    note: 'Readable editorial Naskh',
    googleQuery: 'Noto+Naskh+Arabic:wght@400;600;700',
  },
  {
    id: 'Noto Sans Arabic',
    label: 'Noto Sans Arabic',
    cssFamily: "'Noto Sans Arabic'",
    note: 'Modern Arabic sans',
    googleQuery: 'Noto+Sans+Arabic:wght@400;600',
  },
  {
    id: 'Vazirmatn',
    label: 'Vazirmatn',
    cssFamily: "'Vazirmatn'",
    note: 'Modern Persian / Kurdish sans',
    googleQuery: 'Vazirmatn:wght@400;600;700',
  },
];

export const SYRIAC_FONT_OPTIONS: FontOption[] = [
  {
    id: 'Noto Sans Syriac Eastern',
    label: 'Noto Sans Syriac Eastern',
    cssFamily: "'Noto Sans Syriac Eastern'",
    note: 'East Syriac / Swadaya (Neo-Aramaic)',
    googleQuery: 'Noto+Sans+Syriac+Eastern:wght@400;600',
  },
  {
    id: 'Noto Sans Syriac',
    label: 'Noto Sans Syriac',
    cssFamily: "'Noto Sans Syriac'",
    note: 'Estrangela classical Syriac',
    googleQuery: 'Noto+Sans+Syriac:wght@400;600',
  },
  {
    id: 'Noto Sans Syriac Western',
    label: 'Noto Sans Syriac Western',
    cssFamily: "'Noto Sans Syriac Western'",
    note: 'West Syriac / Serto',
    googleQuery: 'Noto+Sans+Syriac+Western:wght@400;600',
  },
];

export const DEFAULT_FONT_PREFS: FontPreferences = {
  uiFont: 'Plus Jakarta Sans',
  latinFont: 'Charis SIL',
  hebrewFont: 'Frank Ruhl Libre',
  arabicFont: 'Scheherazade New',
  syriacFont: 'Noto Sans Syriac Eastern',
  langScale: 1.05,
};

const STORAGE_KEY = 'naghada_font_prefs_v1';

function findOption(list: FontOption[], id?: string): FontOption {
  return list.find((o) => o.id === id) || list[0];
}

export function loadFontPreferences(): FontPreferences {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_FONT_PREFS };
    const parsed = JSON.parse(raw) as Partial<FontPreferences>;
    return {
      uiFont: findOption(UI_FONT_OPTIONS, parsed.uiFont).id,
      latinFont: findOption(LATIN_FONT_OPTIONS, parsed.latinFont).id,
      hebrewFont: findOption(HEBREW_FONT_OPTIONS, parsed.hebrewFont).id,
      arabicFont: findOption(ARABIC_FONT_OPTIONS, parsed.arabicFont).id,
      syriacFont: findOption(SYRIAC_FONT_OPTIONS, parsed.syriacFont).id,
      langScale:
        typeof parsed.langScale === 'number' && parsed.langScale >= 0.85 && parsed.langScale <= 1.35
          ? parsed.langScale
          : DEFAULT_FONT_PREFS.langScale,
    };
  } catch {
    return { ...DEFAULT_FONT_PREFS };
  }
}

export function saveFontPreferences(prefs: FontPreferences): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // Ignore storage errors in restricted contexts
  }
}

function ensureGoogleFontsLoaded(queries: string[], linkId: string): void {
  const unique = [...new Set(queries.filter(Boolean))].sort();
  if (unique.length === 0) return;
  const href = `https://fonts.googleapis.com/css2?${unique.map((q) => `family=${q}`).join('&')}&display=swap`;
  let el = document.getElementById(linkId) as HTMLLinkElement | null;
  if (el && el.href === href) return;
  if (!el) {
    el = document.createElement('link');
    el.id = linkId;
    el.rel = 'stylesheet';
    document.head.appendChild(el);
  }
  el.href = href;
}

/**
 * Load all selectable Google Fonts once when the user opens the Font Settings modal
 * so every option can be previewed instantaneously without flicker.
 */
export function preloadAllSelectableFonts(): void {
  const allQueries: string[] = [];
  for (const list of [
    UI_FONT_OPTIONS,
    LATIN_FONT_OPTIONS,
    HEBREW_FONT_OPTIONS,
    ARABIC_FONT_OPTIONS,
    SYRIAC_FONT_OPTIONS,
  ]) {
    for (const opt of list) {
      if (opt.googleQuery) allQueries.push(opt.googleQuery);
    }
  }
  ensureGoogleFontsLoaded(allQueries, 'naghada-all-google-fonts');
}

export function applyFontPreferences(prefs: FontPreferences): void {
  const ui = findOption(UI_FONT_OPTIONS, prefs.uiFont);
  const lat = findOption(LATIN_FONT_OPTIONS, prefs.latinFont);
  const heb = findOption(HEBREW_FONT_OPTIONS, prefs.hebrewFont);
  const arb = findOption(ARABIC_FONT_OPTIONS, prefs.arabicFont);
  const syr = findOption(SYRIAC_FONT_OPTIONS, prefs.syriacFont);

  // Load only the active Google Fonts needed for current preferences
  const neededQueries = [
    ui.googleQuery,
    lat.googleQuery,
    heb.googleQuery,
    arb.googleQuery,
    syr.googleQuery,
    'JetBrains+Mono:wght@400;500;600',
  ].filter(Boolean) as string[];
  ensureGoogleFontsLoaded(neededQueries, 'naghada-active-google-fonts');

  // Language stack: chosen SIL/Latin font FIRST (handles all Latin, IPA & combining diacritics cleanly),
  // followed by chosen Hebrew, Arabic, and Syriac fonts (each triggered automatically by Unicode script range!).
  const langStack = `${lat.cssFamily}, ${heb.cssFamily}, ${arb.cssFamily}, ${syr.cssFamily}, 'Charis SIL', 'Noto Sans', serif`;

  // UI stack: chosen UI font FIRST for crisp app chrome, falling back to the language stack so any
  // embedded Lishan Didan, Hebrew, Arabic, or Syriac in UI labels/buttons still renders cleanly.
  const uiStack = `${ui.cssFamily}, ${lat.cssFamily}, ${heb.cssFamily}, ${arb.cssFamily}, ${syr.cssFamily}, system-ui, -apple-system, sans-serif`;

  const monoStack = `'JetBrains Mono', ${langStack}, ui-monospace, SFMono-Regular, Menlo, monospace`;

  const root = document.documentElement.style;
  root.setProperty('--font-ui', uiStack);
  root.setProperty('--font-sans', uiStack);
  root.setProperty('--font-lang', langStack);
  root.setProperty('--font-hebrew', langStack);
  root.setProperty('--font-mono', monoStack);
  root.setProperty('--lang-scale', String(prefs.langScale));
}
