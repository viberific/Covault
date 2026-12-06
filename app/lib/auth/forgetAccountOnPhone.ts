// app/lib/auth/forgetAccountOnPhone.ts
//
// What signing out, or deleting the account, removes from this phone.
//
// Signing out used to clear only the first-paint snapshot. The home-screen
// widget went on drawing the last account's spending, and the merchant names,
// budgets and bank-alert text the app had learned stayed in storage, where
// the next account to sign in would start using them. Deleting the account
// left all of that behind too.
//
// Run only on a sign-out the person ASKED for. An expired session also signs
// the app out, and wiping the phone's memory then would cost the next
// sign-in its remembered merchants for nothing.

import { forgetAccountMemory } from '../capture/localNotificationMemory';
import { forgetAllHolds } from '../capture/pendingHold';
import { discardParkedCapturesFor } from '../capture/pendingCaptureQueue';
import { forgetCommunityFlags } from '../vendors/communityRules';
import { clearFirstPaintCache } from '../cache/firstPaintCache';
import { clearAccountDataOnPhone } from '../native/covaultNotification';

export async function forgetAccountOnPhone(
  userId: string,
  reason: 'signed-out' | 'deleted',
): Promise<void> {
  forgetAccountMemory();
  forgetAllHolds();
  forgetCommunityFlags();
  clearFirstPaintCache();
  // Purchases captured but not yet saved stay for a sign-out — they are
  // replayed only for this same account when it signs back in. A deleted
  // account has nowhere left to file them.
  if (reason === 'deleted') discardParkedCapturesFor(userId);
  await clearAccountDataOnPhone();
}
