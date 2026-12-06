// app/lib/capture/captureNotSavedError.ts
//
// The one failure a captured purchase must always survive: the row could not
// be written. No connection, a token that rotated mid-request, a database that
// answered 500 — none of them say anything about the purchase, only about this
// moment. By the time this is raised the bank's own alert may already be gone
// from the tray and the native queue already emptied, so the parked copy in
// pendingCaptureQueue.ts is the only one left.
//
// Its own class so the queue can tell it from a capture that crashes the
// pipeline every time: that one is given up on after a few tries, while this
// one is kept and retried until the queue's age limit.

export class CaptureNotSavedError extends Error {
  constructor(reason: string) {
    super(`The captured purchase could not be saved: ${reason}`);
    this.name = 'CaptureNotSavedError';
  }
}
