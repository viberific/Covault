/** Local marker writes that complete one notification-processing outcome. */
export interface NotificationMarkerStore {
  isProcessed(key: string): boolean;
  markProcessed(key: string): void;
  isRejected(key: string): boolean;
  markRejected(key: string): void;
  addToReviewQueue(transactionId: string): void;
}

export interface RecentNotificationCache {
  set(key: string, at: number): unknown;
}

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
    isCaptured(capturedKey: string, legacyKey: string): boolean {
      return store.isProcessed(capturedKey) || store.isProcessed(legacyKey);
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

    recordCaptured(inMemoryKey: string, capturedKey: string, at = Date.now()): void {
      recentCache.set(inMemoryKey, at);
      recentRejections.delete(inMemoryKey);
      store.markProcessed(capturedKey);
    },

    recordInsertedTransaction(
      inMemoryKey: string,
      capturedKey: string,
      transactionId: string,
      autoAccepted: boolean,
      at = Date.now(),
    ): void {
      if (!autoAccepted) store.addToReviewQueue(transactionId);
      store.markProcessed(capturedKey);
      recentCache.set(inMemoryKey, at);
      recentRejections.delete(inMemoryKey);
    },
  };
}
