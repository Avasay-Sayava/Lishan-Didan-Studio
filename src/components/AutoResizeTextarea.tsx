import { useLayoutEffect, useRef, type TextareaHTMLAttributes } from 'react';

interface AutoResizeTextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  value: string;
}

/**
 * Multi-line textarea that automatically grows to display the entire content
 * without scrolling, wrapping long lines cleanly and expanding on Enter line breaks.
 */
export function AutoResizeTextarea({ value, className = '', onChange, ...rest }: AutoResizeTextareaProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  const resize = () => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.max(el.scrollHeight, 32)}px`;
  };

  useLayoutEffect(() => {
    resize();
  }, [value]);

  useLayoutEffect(() => {
    const onWinResize = () => resize();
    window.addEventListener('resize', onWinResize);
    return () => window.removeEventListener('resize', onWinResize);
  }, []);

  return (
    <textarea
      ref={ref}
      rows={1}
      value={value}
      onChange={(e) => {
        onChange?.(e);
        requestAnimationFrame(resize);
      }}
      className={`overflow-hidden resize-none whitespace-pre-wrap break-words ${className}`}
      {...rest}
    />
  );
}
