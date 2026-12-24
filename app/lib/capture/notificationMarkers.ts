import { isSeparateAnnouncement } from './captureChannel';

/** Local marker writes that complete one notification-processing outcome. */
export interface NotificationMarkerStore {
  isProcessed(key: string): boolean;
  /** Every stored key that starts with this, for finding recorded post times. */
  processedKeysStartingWith(prefix: string): string[];
  markProcessed(key: string): void;
  isRejected(key: string): boolean;
  markRejected(key: string): void;
  addToReviewQueue(transactionId: string): void;
}

export interface RecentNotificationCache {
  set(key: string, at: number): unknown;
}

/** Joins a captured key to the moment its alert was posted. */
const POSTED_AT = '@';

export function createNotificationMarkers(
  recentCache: RecentNotificationCache,
  store: NotificationMarkerStore,
  /**
   * Which of the recent keys were turned down rather than captured. The recent
   * cache holds both, and a repeat of a rejection has to be told apart from a
   * repeat of a purchase (see `alreadyRejected` on the pipeline's result). The
   * stored rejection marker says the same thing, but storage can be missing or
   * full, so this is kept beside the cache that it describes.
   */
  recentRejections: Set<string> = new Set(),
) {
  return {
    /**
     * Is this alert already in the ledger?
     *
     * The key covers the wording and the day, which the second coffee of the
     * day shares with the first. So when the phone gave a post time, the times
     * already recorded under the key decide: only an alert well clear of every
     * one of them is a new purchase. A key with no times under it was recorded
     * before they were kept, and still counts as captured.
     */
    isCaptured(capturedKey: string, legacyKey: string, postedAt?: number): boolean {
      if (store.isProcessed(legacyKey)) return true;
      if (!store.isProcessed(capturedKey)) return false;
      const times = store
        .processedKeysStartingWith(`${capturedKey}${POSTED_AT}`)
        .map((key) => Number(key.slice(capturedKey.length + POSTED_AT.length)));
      return times.length === 0
        || times.some((time) => !isSeparateAnnouncement(time, postedAt));
    },

    isRejected(key: string): boolean {
      return store.isRejected(key);
    },

    rememberRecent(key: string, at = Date.now()): void {
      recentCache.set(key, at);
    },

    recordRejected(key: string, at = Date.now()): void {
      recentCache.set(key, at);
      recentRejections.add(key);
      store.markRejected(key);
    },

    /** Was this alert last turned down, rather than captured? */
    wasRejected(key: string): boolean {
      return recentRejections.has(key) || store.isRejected(key);
    },

    recordCaptured(
      inMemoryKey: string,
      capturedKey: string,
      at = Date.now(),
      postedAt?: number,
    ): void {
      recentCache.set(inMemoryKey, at);
      recentRejections.delete(inMemoryKey);
      store.markProcessed(capturedKey);
      if (postedAt) store.markProcessed(`${capturedKey}${POSTED_AT}${postedAt}`);
    },

    recordInsertedTransaction(
      inMemoryKey: string,
      capturedKey: string,
      transactionId: string,
      autoAccepted: boolean,
      at = Date.now(),
      postedAt?: number,
    ): void {
      if (!autoAccepted) store.addToReviewQueue(transactionId);
      store.markProcessed(capturedKey);
      if (postedAt) store.markProcessed(`${capturedKey}${POSTED_AT}${postedAt}`);
      recentCache.set(inMemoryKey, at);
      recentRejections.delete(inMemoryKey);
    },
  };
}
