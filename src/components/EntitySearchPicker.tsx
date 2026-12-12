import React, { useMemo, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import type { EntityRef } from '../../shared/types';
import type { EntityIndex } from '../lib/entityResolver';

interface EntitySearchPickerProps {
  resolver: EntityIndex;
  kind?: 'all' | 'word' | 'root' | 'stem';
  placeholder?: string;
  excludeIds?: string[];
  onSelect: (ref: EntityRef) => void;
}

export const EntitySearchPicker: React.FC<EntitySearchPickerProps> = ({
  resolver,
  kind = 'all',
  placeholder = 'Search headword, root, gloss, or ID…',
  excludeIds = [],
  onSelect,
}) => {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const excludeSet = useMemo(() => new Set(excludeIds), [excludeIds]);
  const results = useMemo(() => {
    return resolver.search(query, kind, 14).filter((r) => !excludeSet.has(r.id));
  }, [resolver, query, kind, excludeSet]);

  return (
    <div ref={boxRef} className="relative flex-1 min-w-[200px]">
      <div className="relative flex items-center">
        <Search className="w-3.5 h-3.5 text-[#8A867C] absolute left-2 pointer-events-none" />
        <input
          type="text"
          value={query}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 160)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={placeholder}
          className="w-full h-7 pl-7 pr-2 text-xs bg-white dark:bg-[#171A1E] border border-[#D8D4C8] dark:border-[#2C323B] rounded focus:outline-none focus:border-[#0F5C6E]"
        />
      </div>
      {open && results.length > 0 && (
        <div className="absolute z-40 left-0 right-0 mt-1 max-h-60 overflow-y-auto bg-white dark:bg-[#181B20] border border-[#D8D4C8] dark:border-[#2C323B] rounded shadow-lg divide-y divide-[#ECEAE2] dark:divide-[#232830]">
          {results.map((ref) => (
            <button
              key={ref.id}
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onSelect(ref);
                setQuery('');
                setOpen(false);
              }}
              className="w-full px-2.5 py-1.5 text-left hover:bg-[#0F5C6E]/10 dark:hover:bg-[#38BDF8]/12 flex items-center justify-between gap-2 cursor-pointer"
            >
              <div className="min-w-0 flex items-center gap-2">
                <span
                  className={`font-lang font-semibold text-[13px] ${
                    ref.targetType === 'root'
                      ? 'tracking-wide text-[#0F5C6E] dark:text-[#38BDF8]'
                      : 'text-[#171614] dark:text-white'
                  }`}
                >
                  {ref.label}
                </span>
                {ref.sublabel && <span className="text-[10px] text-[#6C6960] dark:text-[#8E959E]">({ref.sublabel})</span>}
                <span className="text-[11.5px] text-[#57544C] dark:text-[#9CA3AF] truncate">{ref.glossEn}</span>
                {ref.glossHe && (
                  <bdi className="text-[11.5px] text-[#0F5C6E] dark:text-[#7DD3FC] font-hebrew truncate" dir="rtl">
                    {ref.glossHe}
                  </bdi>
                )}
              </div>
              <span className="font-mono text-[10px] text-[#8A867C] shrink-0">{ref.id}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
};
