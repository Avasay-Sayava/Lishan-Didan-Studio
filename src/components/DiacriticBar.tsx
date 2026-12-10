import { NAGHADA_DIACRITICS, insertCharacterAtActiveInput } from '../lib/diacritics';

interface DiacriticBarProps {
  visible: boolean;
  onInserted?: (ch: string) => void;
}

export function DiacriticBar({ visible, onInserted }: DiacriticBarProps) {
  if (!visible) return null;

  return (
    <div
      className="no-print border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#EFECE3]/85 dark:bg-[#16191D] px-2.5 py-1 flex items-center gap-1 overflow-x-auto shrink-0"
      aria-label="Naghada diacritic character bar"
    >
      <span className="text-[11px] font-medium text-[#6C6960] dark:text-[#8E959E] mr-1.5 whitespace-nowrap shrink-0">
        Naghada:
      </span>
      {NAGHADA_DIACRITICS.map(({ ch, label }) => (
        <button
          key={ch}
          type="button"
          title={label}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            const ok = insertCharacterAtActiveInput(ch);
            if (ok) onInserted?.(ch);
          }}
          className="h-6 min-w-[26px] px-1.5 text-[13px] font-mono rounded border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#1E2228] text-[#171614] dark:text-[#ECEEEB] hover:border-[#0F5C6E] hover:text-[#0F5C6E] dark:hover:border-[#38BDF8] dark:hover:text-[#38BDF8] active:scale-95 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {ch}
        </button>
      ))}
    </div>
  );
}
