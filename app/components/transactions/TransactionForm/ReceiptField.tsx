import type React from 'react';
import { useRef } from 'react';

interface ReceiptFieldProps {
  hasReceipt: boolean;
  /** The photo to show as a thumbnail; null while it loads. */
  url: string | null;
  /** True while a picked photo is being prepared. */
  preparing: boolean;
  /** Read-only: a partner's purchase can be looked at, not changed. */
  readOnly?: boolean;
  onPick: (file: File) => void;
  onView: () => void;
}

/**
 * The "Receipt" line under the date in the edit sheet. Shaped exactly like
 * the Date row above it, so the sheet gains one quiet line rather than a new
 * kind of control: "Add" with a paperclip when there is none, a small
 * thumbnail once there is.
 */
const ReceiptField: React.FC<ReceiptFieldProps> = ({ hasReceipt, url, preparing, readOnly = false, onPick, onView }) => {
  const inputRef = useRef<HTMLInputElement>(null);
  if (readOnly && !hasReceipt) return null;

  const rowClass = 'relative min-w-0 flex-1 min-h-12 flex items-center justify-between p-3 bg-slate-50 dark:bg-slate-800/50 rounded-2xl border border-slate-100 dark:border-slate-800 cursor-pointer active:scale-[0.98] transition-all dialog-transition';
  const label = <span className="text-[11px] font-semibold text-slate-600 dark:text-slate-400 tracking-wide ml-1">Receipt</span>;

  return (
    <>
      {hasReceipt ? (
        <button type="button" onClick={onView} className={rowClass} aria-label="View receipt">
          {label}
          <span className="flex items-center gap-2">
            <span className="text-[11px] font-bold tracking-wide text-slate-600 dark:text-slate-100">View</span>
            {url ? (
              <img src={url} alt="" className="w-8 h-8 rounded-lg object-cover border border-slate-200 dark:border-slate-700" />
            ) : (
              <span className="w-8 h-8 rounded-lg bg-slate-200/70 dark:bg-slate-700/70 motion-safe:animate-pulse" aria-hidden="true" />
            )}
          </span>
        </button>
      ) : (
        <button
          type="button"
          onClick={() => inputRef.current?.click()}
          disabled={preparing}
          aria-busy={preparing}
          aria-label={preparing ? 'Preparing the receipt photo' : 'Add a receipt'}
          className={rowClass}
        >
          {label}
          <span className="flex items-center gap-2">
            <span className="text-[11px] font-bold tracking-wide text-slate-600 dark:text-slate-100">{preparing ? 'Preparing…' : 'Add'}</span>
            <svg aria-hidden="true" className="w-4 h-4 text-slate-600 dark:text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
              </svg>
          </span>
        </button>
      )}
      <input
        ref={inputRef}
        type="file"
        accept="image/*"
        // Opens the phone's camera straight away: a receipt is photographed
        // at the till, not picked from the gallery.
        capture="environment"
        data-testid="receipt-photo-input"
        className="hidden"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = '';
          if (file) onPick(file);
        }}
      />
    </>
  );
};

export default ReceiptField;
