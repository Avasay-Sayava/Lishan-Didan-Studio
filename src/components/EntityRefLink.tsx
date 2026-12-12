import React from 'react';
import { AlertTriangle, ArrowUpRight, Play, X } from 'lucide-react';
import type { EntityIndex } from '../lib/entityResolver';
import { useAudioCuts } from '../lib/audioCutContext';

interface EntityRefLinkProps {
  id: string;
  resolver: EntityIndex;
  onJump?: (type: 'word' | 'root', id: string) => void;
  relation?: string;
  preferredSurface?: string;
  compact?: boolean;
  showId?: boolean;
  showAudio?: boolean;
  onRemove?: () => void;
}

export const EntityRefLink: React.FC<EntityRefLinkProps> = ({
  id,
  resolver,
  onJump,
  relation,
  preferredSurface,
  compact = false,
  showId = true,
  showAudio = true,
  onRemove,
}) => {
  const ref = resolver.resolve(id);
  const { getBestCutForEntry, activePlayback, playAttestation, stopPlayback } = useAudioCuts();
  const isRoot = ref.targetType === 'root';
  const gloss = ref.glossEn || ref.glossHe;
  const cut = !ref.broken && showAudio ? getBestCutForEntry(ref.targetId, preferredSurface) : undefined;
  const isPlayingThis = Boolean(cut && activePlayback?.playing && activePlayback.attestation.id === cut.id);

  if (ref.broken) {
    return (
      <span
        className="inline-flex items-center gap-1 rounded border border-red-200 dark:border-red-900/60 bg-red-50 dark:bg-red-950/40 px-1.5 py-0.5 text-xs text-red-800 dark:text-red-300"
        title={`Broken reference: ${id} does not exist in the current glossary`}
      >
        <AlertTriangle className="w-3 h-3 shrink-0" />
        <span className="font-mono font-semibold">{id}</span>
        <span className="text-[10px] opacity-80">(unresolved)</span>
        {onRemove && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onRemove();
            }}
            className="ml-0.5 hover:opacity-75 cursor-pointer"
            title="Remove reference"
          >
            <X className="w-3 h-3" />
          </button>
        )}
      </span>
    );
  }

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded border transition-colors ${
        isPlayingThis
          ? 'border-[#0F5C6E] dark:border-[#38BDF8] bg-[#0F5C6E]/14 dark:bg-[#38BDF8]/18 text-[#171614] dark:text-white animate-word-pulse'
          : isRoot
            ? 'border-[#0F5C6E]/35 dark:border-[#38BDF8]/35 bg-[#0F5C6E]/7 dark:bg-[#38BDF8]/10 text-[#171614] dark:text-[#ECEEEB] hover:border-[#0F5C6E]'
            : 'border-[#D8D4C8] dark:border-[#2C323B] bg-[#FAF9F5] dark:bg-[#181B20] text-[#171614] dark:text-[#ECEEEB] hover:border-[#0F5C6E]'
      } ${compact ? 'px-1.5 py-0.5 text-[11px]' : 'px-2 py-0.5 text-xs'}`}
    >
      {cut && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            if (isPlayingThis) stopPlayback();
            else playAttestation(cut);
          }}
          title={`Play recording cut "${cut.target.surface}" (${cut.speaker}, ${cut.startSec.toFixed(2)}s–${cut.endSec.toFixed(2)}s)`}
          className={`inline-flex items-center justify-center rounded px-1 py-0.5 shrink-0 cursor-pointer transition-colors ${
            isPlayingThis
              ? 'bg-[#0F5C6E] text-white'
              : 'text-[#0F5C6E] dark:text-[#38BDF8] hover:bg-[#0F5C6E]/15'
          }`}
        >
          {isPlayingThis ? (
            <span className="flex items-end gap-[1.5px] h-2.5 w-2.5">
              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-1" />
              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-2" />
              <span className="w-[2px] h-full rounded-full bg-current animate-eq-bar-3" />
            </span>
          ) : (
            <Play className="w-2.5 h-2.5 fill-current" />
          )}
        </button>
      )}
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onJump?.(ref.targetType, ref.targetId);
        }}
        className={`inline-flex items-center gap-1.5 text-left ${onJump ? 'cursor-pointer' : 'cursor-default'}`}
        title={`${ref.label}${ref.sublabel ? ` (${ref.sublabel})` : ''} — ${ref.glossEn}${ref.glossHe ? ` / ${ref.glossHe}` : ''} [${ref.id}]`}
      >
        {relation && (
          <span className="text-[10px] uppercase tracking-wider font-semibold text-[#6C6960] dark:text-[#8E959E]">
            {relation}:
          </span>
        )}
        <span
          className={`font-semibold ${
            isRoot ? 'font-mono text-[#0F5C6E] dark:text-[#38BDF8]' : 'text-[#171614] dark:text-white'
          }`}
        >
          {ref.label}
        </span>
        {ref.sublabel && !compact && (
          <span className="text-[10px] text-[#6C6960] dark:text-[#8E959E]">({ref.sublabel})</span>
        )}
        {gloss && (
          <span className="text-[#57544C] dark:text-[#9CA3AF] truncate max-w-[150px]">
            “{ref.glossEn || ref.glossHe}”
          </span>
        )}
        {ref.glossHe && ref.glossEn && !compact && (
          <bdi className="text-[#0F5C6E] dark:text-[#7DD3FC] font-hebrew truncate max-w-[90px]" dir="rtl">
            {ref.glossHe}
          </bdi>
        )}
        {showId && <span className="font-mono text-[10px] text-[#8A867C] dark:text-[#6B7280]">{ref.id}</span>}
        {onJump && <ArrowUpRight className="w-3 h-3 text-[#8A867C] shrink-0" />}
      </button>
      {onRemove && (
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onRemove();
          }}
          className="text-[#8A867C] hover:text-red-600 pl-0.5 cursor-pointer"
          title="Remove link"
        >
          <X className="w-3 h-3" />
        </button>
      )}
    </span>
  );
};
