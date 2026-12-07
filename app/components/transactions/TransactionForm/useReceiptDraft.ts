// app/components/transactions/useReceiptDraft.ts
//
// The receipt as the edit sheet holds it before Save: the one already on the
// purchase, a new photo waiting to be uploaded, or "taken off".
//
// Nothing is uploaded or removed until the purchase is saved. Closing the
// sheet without saving leaves the purchase and its receipt exactly as they
// were — the same promise every other field in the sheet makes.

import { useEffect, useState } from 'react';
import { receiptImageUrl } from '../../../lib/receipts/receiptStorage';

export const RECEIPT_LOAD_ERROR = 'The receipt couldn’t be loaded. Check your connection and try again.';

export function useReceiptDraft(existingPath: string | null) {
  const [photo, setPhoto] = useState<Blob | null>(null);
  const [photoUrl, setPhotoUrl] = useState<string | null>(null);
  const [removed, setRemoved] = useState(false);
  const [storedUrl, setStoredUrl] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  // The photo already on the purchase, fetched through the signed-in session.
  useEffect(() => {
    if (!existingPath) return;
    let live = true;
    receiptImageUrl(existingPath)
      .then((url) => {
        if (live) setStoredUrl(url);
      })
      .catch(() => {
        if (live) setLoadError(RECEIPT_LOAD_ERROR);
      });
    return () => {
      live = false;
    };
  }, [existingPath]);

  // A picked photo is drawn from memory until it is saved.
  useEffect(() => {
    if (!photo) {
      setPhotoUrl(null);
      return;
    }
    const url = URL.createObjectURL(photo);
    setPhotoUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const hasStored = !!existingPath && !removed;

  return {
    /** A new photo waiting to be uploaded on Save. */
    photo,
    /** Whether the sheet currently shows a receipt at all. */
    hasReceipt: photo !== null || hasStored,
    /** What to draw: the new photo, else the stored one (null while it loads). */
    url: photo ? photoUrl : hasStored ? storedUrl : null,
    loadError: photo ? null : hasStored ? loadError : null,
    attach(next: Blob) {
      setPhoto(next);
    },
    remove() {
      setPhoto(null);
      setRemoved(true);
    },
    /**
     * What Save writes to the purchase's receipt column: undefined when the
     * receipt was not touched, null when it was taken off. A new photo is
     * uploaded by the caller, which then writes its path.
     */
    unchangedOrRemoved(): null | undefined {
      return removed && !photo && existingPath ? null : undefined;
    },
  };
}
