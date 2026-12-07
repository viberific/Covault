import type React from 'react';
import { useRef } from 'react';
import Portal from '../../common/Portal';
import CloseButton from '../../common/CloseButton';
import { useDialogInteraction } from '../../../hooks/useDialogInteraction';
import { useDialogExit } from '../../../hooks/useDialogExit';

interface ReceiptViewerProps {
  /** Where to draw the photo from; null while it is still loading. */
  url: string | null;
  /** Why the photo could not be shown, when it could not. */
  error?: string | null;
  onClose: () => void;
  /** Take the receipt off the purchase. Absent for a partner's purchase. */
  onRemove?: () => void;
}

/**
 * The receipt photo, full size, over everything else. Rendered through
 * Portal so it sits above the edit sheet it was opened from.
 */
const ReceiptViewer: React.FC<ReceiptViewerProps> = ({ url, error, onClose, onRemove }) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  const { isClosing, close } = useDialogExit();
  const dismiss = () => close(onClose);
  const handleKeyDown = useDialogInteraction(dialogRef, dismiss, { disabled: isClosing });

  return (
    <Portal>
      <div className={`fixed inset-0 z-[120] flex items-center justify-center p-4 bg-slate-900/80 backdrop-blur-md ${isClosing ? 'dialog-exiting dialog-exit-backdrop' : 'animate-in fade-in dialog-motion'}`}>
        <div
          ref={dialogRef}
          role="dialog"
          aria-modal="true"
          aria-label="Receipt"
          tabIndex={-1}
          onKeyDown={handleKeyDown}
          className={`flex w-full max-w-sm flex-col gap-4 max-h-[calc(100dvh-2rem)] bg-white dark:bg-slate-900 rounded-[2rem] p-5 shadow-2xl border ring-1 ring-inset ring-white/10 dark:ring-white/[0.04] border-slate-100 dark:border-slate-800/60 ${isClosing ? 'dialog-exiting dialog-exit-surface' : 'animate-in zoom-in-95 dialog-motion'}`}
        >
          <div className="flex shrink-0 items-center justify-between">
            <h2 className="text-lg font-bold text-slate-600 dark:text-slate-100 tracking-tight">Receipt</h2>
            <CloseButton onClick={dismiss} />
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain rounded-2xl bg-slate-50 dark:bg-slate-800/50 no-scrollbar">
            {url ? (
              <img src={url} alt="The receipt" className="w-full h-auto rounded-2xl" />
            ) : (
              <div className="flex h-48 items-center justify-center px-6 text-center text-sm font-medium text-slate-500 dark:text-slate-400" role={error ? 'alert' : 'status'}>
                {error ?? 'Loading the receipt…'}
              </div>
            )}
          </div>

          {onRemove && (
            <button
              type="button"
              onClick={() => close(onRemove)}
              className="w-full min-h-11 shrink-0 py-3 bg-slate-200 hover:bg-slate-300 dark:bg-slate-700 dark:hover:bg-slate-600 text-slate-600 dark:text-slate-200 rounded-2xl font-semibold text-xs active:scale-[0.97] transition-all dialog-transition tracking-wide"
            >
              Remove receipt
            </button>
          )}
        </div>
      </div>
    </Portal>
  );
};

export default ReceiptViewer;
