import type { ReactNode } from 'react';
import { Search, X } from 'lucide-react';

interface WindowSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  className?: string;
  size?: 'sm' | 'md';
  /** Mark as the active window's primary search bar so pressing `/` focuses it */
  primaryShortcut?: boolean;
  resultCount?: number;
}

export function WindowSearchInput({
  value,
  onChange,
  placeholder,
  className = '',
  size = 'sm',
  primaryShortcut = true,
  resultCount,
}: WindowSearchInputProps) {
  const heightCls = size === 'md' ? 'h-8 text-xs' : 'h-7 text-xs';
  return (
    <div className={`relative ${className}`}>
      <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#8A867C] pointer-events-none" />
      <input
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        data-window-search={primaryShortcut ? 'true' : undefined}
        className={`w-full ${heightCls} pl-8 ${
          value || typeof resultCount === 'number' ? 'pr-14' : 'pr-7'
        } rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#111315] text-[#171614] dark:text-[#ECEEEB] placeholder:text-[#8A867C] focus:outline-none focus:border-[#0F5C6E] dark:focus:border-[#38BDF8] transition-colors`}
      />
      <div className="absolute right-1.5 top-1/2 -translate-y-1/2 flex items-center gap-1">
        {value && typeof resultCount === 'number' && (
          <span className="font-mono text-[10px] text-[#8A867C] tabular-nums select-none">
            {resultCount}
          </span>
        )}
        {value ? (
          <button
            type="button"
            onClick={() => onChange('')}
            title="Clear search"
            className="p-0.5 rounded text-[#8A867C] hover:text-[#171614] dark:hover:text-white cursor-pointer"
          >
            <X className="w-3 h-3" />
          </button>
        ) : primaryShortcut ? (
          <kbd className="hidden sm:inline-block px-1 py-0 text-[9.5px] font-mono text-[#8A867C] border border-[#E4E1D8] dark:border-[#2A3038] rounded select-none">
            /
          </kbd>
        ) : null}
      </div>
    </div>
  );
}

interface ToggleFilterButtonProps {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
  count?: number;
  title?: string;
  size?: 'xs' | 'sm';
  className?: string;
}

export function ToggleFilterButton({
  active,
  onClick,
  children,
  count,
  title,
  size = 'xs',
  className = '',
}: ToggleFilterButtonProps) {
  const sizeCls = size === 'sm' ? 'h-7 px-2.5 text-xs' : 'h-6 px-2 text-[11px]';
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      title={title}
      className={`${sizeCls} rounded-md border inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
        active
          ? 'border-[#0F5C6E] bg-[#0F5C6E] text-white font-medium'
          : 'border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#171B20] text-[#57544C] dark:text-[#9CA3AF] hover:border-[#0F5C6E]/60 hover:text-[#171614] dark:hover:text-[#ECEEEB]'
      } ${className}`}
    >
      <span>{children}</span>
      {typeof count === 'number' && (
        <span className={`font-mono text-[10px] tabular-nums ${active ? 'text-white/85' : 'opacity-65'}`}>
          {count}
        </span>
      )}
    </button>
  );
}

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  count?: number;
  title?: string;
}

interface SegmentedToggleProps<T extends string> {
  value: T;
  onChange: (next: T) => void;
  options: ReadonlyArray<SegmentedOption<T>>;
  size?: 'xs' | 'sm';
  className?: string;
}

export function SegmentedToggle<T extends string>({
  value,
  onChange,
  options,
  size = 'xs',
  className = '',
}: SegmentedToggleProps<T>) {
  const btnCls = size === 'sm' ? 'h-6 px-2.5 text-xs' : 'h-[22px] px-2 text-[11px]';
  return (
    <div
      role="group"
      className={`inline-flex items-center p-0.5 rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-[#EFECE3]/85 dark:bg-[#181C21] shrink-0 ${className}`}
    >
      {options.map((opt) => {
        const active = value === opt.value;
        return (
          <button
            key={opt.value}
            type="button"
            aria-pressed={active}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={`${btnCls} rounded-[4px] inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition-colors duration-150 cursor-pointer ${
              active
                ? 'bg-white dark:bg-[#272E37] text-[#0F5C6E] dark:text-[#38BDF8] font-medium shadow-2xs'
                : 'text-[#6C6960] dark:text-[#9CA3AF] hover:text-[#171614] dark:hover:text-white'
            }`}
          >
            <span>{opt.label}</span>
            {typeof opt.count === 'number' && (
              <span className="font-mono text-[10px] tabular-nums opacity-70">{opt.count}</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
