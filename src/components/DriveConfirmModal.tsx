import { CloudUpload, FileAudio, FolderLock, Layers, ShieldCheck, X } from 'lucide-react';
import type { DriveSyncPlan, DriveUserInfo } from '../../shared/types';

interface DriveConfirmModalProps {
  open: boolean;
  user: DriveUserInfo | null;
  plan: DriveSyncPlan | null;
  includeWorkbench: boolean;
  onToggleWorkbench: (next: boolean) => void;
  busy: boolean;
  progressText?: string;
  onConfirm: () => void;
  onCancel: () => void;
}

function fmtBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Mandatory explicit confirmation dialog shown before ANY Google Drive write,
 * overwrite, or audio upload. Never silently mutates the user's Google Drive.
 */
export function DriveConfirmModal({
  open,
  user,
  plan,
  includeWorkbench,
  onToggleWorkbench,
  busy,
  progressText,
  onConfirm,
  onCancel,
}: DriveConfirmModalProps) {
  if (!open || !plan) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[1px] flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="drive-confirm-title"
    >
      <div className="w-full max-w-lg rounded-md border border-[#D8D4C8] dark:border-[#2C323B] bg-white dark:bg-[#16191D] shadow-xl overflow-hidden text-[#171614] dark:text-[#ECEEEB]">
        {/* Header */}
        <div className="px-4 py-3 border-b border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CloudUpload className="w-4 h-4 text-[#0F5C6E] dark:text-[#38BDF8] shrink-0" />
            <h2 id="drive-confirm-title" className="text-sm font-semibold truncate">
              Confirm Private Google Drive Sync
            </h2>
          </div>
          {!busy && (
            <button
              type="button"
              onClick={onCancel}
              aria-label="Close"
              className="p-1 rounded text-[#6C6960] hover:text-[#171614] dark:hover:text-white cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        {/* Body */}
        <div className="p-4 space-y-3 text-xs">
          <div className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] space-y-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#6C6960] dark:text-[#8E959E]">Google Account</span>
              <span className="font-medium truncate">{user?.email || user?.displayName || 'Connected'}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#6C6960] dark:text-[#8E959E]">Target Drive Folder</span>
              <span className="font-mono text-[#0F5C6E] dark:text-[#38BDF8] inline-flex items-center gap-1">
                <FolderLock className="w-3 h-3" /> {plan.folderName}/
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#6C6960] dark:text-[#8E959E]">Scope</span>
              <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-400">
                drive.file (this app&apos;s folder only)
              </span>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="font-medium flex items-center justify-between gap-2">
              <span>
                {plan.isNewVault ? 'Create Vault & Write' : 'Update'} Curated Archive ({plan.curatedFiles.length} changed)
              </span>
              {(plan.skippedUnchangedCount ?? 0) > 0 && (
                <span className="font-mono text-[10.5px] text-emerald-700 dark:text-emerald-400">
                  {plan.skippedUnchangedCount} unchanged skipped
                </span>
              )}
            </div>
            <div className="max-h-32 overflow-y-auto p-2 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] font-mono text-[10.5px] text-[#57544C] dark:text-[#9CA3AF] space-y-0.5">
              {plan.curatedFiles.length > 0 ? (
                plan.curatedFiles.map((f) => (
                  <div key={f} className="truncate">
                    {f}
                  </div>
                ))
              ) : (
                <div className="text-emerald-700 dark:text-emerald-400">
                  All curated files are already up to date on Drive.
                </div>
              )}
            </div>
          </div>

          {/* Private Cross-Device Workbench Toggle */}
          <label className="p-2.5 rounded border border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#111315] flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={includeWorkbench}
              disabled={busy}
              onChange={(e) => onToggleWorkbench(e.target.checked)}
              className="mt-0.5 accent-[#0F5C6E]"
            />
            <div className="space-y-0.5 min-w-0">
              <div className="font-medium flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#0F5C6E] dark:text-[#38BDF8]" />
                <span>
                  Also sync private <code className="font-mono">workbench/</code> (staging &amp; dismissed)
                </span>
              </div>
              {includeWorkbench && plan.workbenchFiles.length > 0 && (
                <div className="font-mono text-[10.5px] text-[#0F5C6E] dark:text-[#38BDF8] space-y-0.5 pt-0.5">
                  {plan.workbenchFiles.map((wf) => (
                    <div key={wf} className="truncate">
                      {wf}
                    </div>
                  ))}
                </div>
              )}
              <p className="text-[11px] text-[#6C6960] dark:text-[#8E959E]">
                Lets you edit staged WhatsApp &amp; fieldwork drafts across your phone and computer. Strictly kept out of
                curated exports, archives, PDFs, and GitHub pushes.
              </p>
            </div>
          </label>

          {/* Audio Uploads */}
          {plan.audioUploads.length > 0 && (
            <div className="p-2.5 rounded border border-[#0F5C6E]/30 bg-[#0F5C6E]/6 dark:bg-[#38BDF8]/10 space-y-1">
              <div className="font-medium flex items-center gap-1.5 text-[#0F5C6E] dark:text-[#38BDF8]">
                <FileAudio className="w-3.5 h-3.5" />
                <span>
                  Upload {plan.audioUploads.length} new private audio recording
                  {plan.audioUploads.length > 1 ? 's' : ''} to <code className="font-mono">audio/</code>
                </span>
              </div>
              <div className="max-h-20 overflow-y-auto font-mono text-[10.5px] text-[#57544C] dark:text-[#CBD5E1] space-y-0.5">
                {plan.audioUploads.map((a) => (
                  <div key={a.filename} className="flex items-center justify-between gap-2">
                    <span className="truncate">{a.filename}</span>
                    <span className="shrink-0 opacity-75">{fmtBytes(a.bytes)}</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex items-center gap-1.5 text-[11px] text-emerald-700 dark:text-emerald-400">
            <ShieldCheck className="w-3.5 h-3.5 shrink-0" />
            <span>
              Runs in the background directly from your browser to your private Google Drive — you can keep working while files upload.
            </span>
          </div>

          {busy && progressText && (
            <div className="p-2 rounded bg-[#0F5C6E]/10 dark:bg-[#38BDF8]/15 font-mono text-[11px] text-[#0F5C6E] dark:text-[#38BDF8]">
              {progressText}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 border-t border-[#E4E1D8] dark:border-[#252A30] bg-[#FAF9F5] dark:bg-[#15181C] flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="h-8 px-3 rounded border border-[#D8D4C8] dark:border-[#2C323B] text-xs font-medium cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={onConfirm}
            className="h-8 px-3.5 rounded bg-[#0F5C6E] hover:bg-[#0C4A59] text-white text-xs font-medium inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <CloudUpload className="w-3.5 h-3.5" />
            {busy ? 'Syncing in Background…' : 'Sync in Background'}
          </button>
        </div>
      </div>
    </div>
  );
}
