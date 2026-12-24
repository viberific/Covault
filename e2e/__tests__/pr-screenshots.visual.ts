import { existsSync, readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect } from '../pr-screenshots.fixtures.ts';

type ScreenshotName = `mobile-${'dashboard' | 'manual-filled' | 'manual-invalid'}-${'dark' | 'light'}.png`
  | 'mobile-review-dark.png' | 'mobile-settings-light.png'
  | 'mobile-review-filing-dark.png' | 'mobile-review-rejected-dark.png'
  | 'mobile-review-mixed-shop-dark.png' | 'mobile-review-split-dark.png'
  | 'mobile-manual-split-light.png' | 'mobile-away-dark.png'
  | 'mobile-account-unreachable-dark.png';

async function capture(page: Page, name: ScreenshotName) {
  const directory = process.env.COVAULT_SCREENSHOT_DIR;
  if (!directory || !isAbsolute(directory)) throw new Error('COVAULT_SCREENSHOT_DIR must be an absolute directory.');
  await mkdir(directory, { recursive: true });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all(document.getAnimations().filter(animation =>
      animation.effect?.getTiming().iterations !== Infinity,
    ).map(animation => animation.finished.catch(() => {})));
  });
  await page.screenshot({ path: join(directory, name), type: 'png',
    fullPage: false, animations: 'disabled', caret: 'hide', scale: 'css' });
}

async function captureReview(page: Page) {
  await page.getByRole('button', { name: 'Open review', exact: true }).click();
  await expect(page.getByText('Corner Cafe', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Accept', exact: true })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Delete all 1 captured transactions', exact: true })).toBeVisible();
  await capture(page, 'mobile-review-dark.png');

  let finishWrite!: () => void;
  const responseReady = new Promise<void>(resolve => { finishWrite = resolve; });
  await page.route(/\/mock-supabase\/rest\/v1\/transactions\?/, async route => {
    if (route.request().method() !== 'PATCH') {
      await route.fallback();
      return;
    }
    await responseReady;
    await route.fulfill({ status: 403, json: { message: 'Synthetic write rejection' } });
  });
  const writing = page.waitForRequest(request => request.method() === 'PATCH'
    && request.url().includes('/rest/v1/transactions?'));
  await page.getByRole('button', { name: 'Accept', exact: true }).click();
  await writing;
  try {
    await capture(page, 'mobile-review-filing-dark.png');
  } finally {
    finishWrite();
  }
  await expect(page.getByRole('alert')).toBeVisible();
  await capture(page, 'mobile-review-rejected-dark.png');
}

async function captureSettings(page: Page) {
  // The loaded dashboard's settings cog currently has a stable HTML id.
  await page.locator('#settings-button').click();
  const settings = page.getByRole('dialog', { name: 'Vault Settings', exact: true });
  await expect(settings).toBeVisible();
  await expect(settings.getByText('Monthly Income', { exact: true })).toBeVisible();
  await expect(settings.locator('#settings-income-container').getByRole('spinbutton')).toHaveValue('5000');
  await capture(page, 'mobile-settings-light.png');
}

for (const { theme, htmlClass, captureMore } of [
  { theme: 'dark', htmlClass: /\bdark\b/, captureMore: captureReview },
  { theme: 'light', htmlClass: /^(?!.*\bdark\b)/, captureMore: captureSettings },
] as const) {
  test.describe(`${theme} PR screenshots`, () => {
    test.use({ screenshotTheme: theme });

    test('captures the fixed mobile household and expense states', async ({ page }) => {
      await page.goto('/');
      const html = page.locator('html');
      await expect(html).toHaveClass(htmlClass);
      await expect(html).not.toHaveClass(/theme-transitioning/);
      await expect(page.getByRole('heading', { name: 'Groceries', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Leisure', exact: true })).toBeVisible();
      await expect(page.locator('#balance-header')).toContainText('4,937');
      await expect(page.getByRole('button', { name: 'Add transaction', exact: true })).toBeVisible();
      await capture(page, `mobile-dashboard-${theme}.png`);

      await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'Manual entry', exact: true });
      const amount = form.getByLabel('Amount', { exact: true });
      const vendor = form.getByRole('combobox', { name: 'Vendor' });
      const confirm = form.getByRole('button', { name: 'Confirm Entry', exact: true });
      await expect(amount).toBeFocused();
      await amount.fill('12.34');
      await amount.press('Enter');
      await expect(vendor).toBeFocused();
      await vendor.fill('Corner Store');
      await vendor.press('Enter');
      await form.getByRole('button', { name: 'Groceries', exact: true }).click();
      await expect(amount).toHaveValue('12.34');
      await expect(vendor).toHaveValue('Corner Store');
      await expect(confirm).toBeEnabled();
      await capture(page, `mobile-manual-filled-${theme}.png`);

      await form.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(form).toBeHidden();
      await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
      await expect(amount).toBeFocused();
      await amount.fill('0');
      await amount.press('Enter');
      await expect(form.getByText('Enter an amount greater than zero, with up to two decimal places.', { exact: true })).toBeVisible();
      await expect(confirm).toBeDisabled();
      await expect(vendor).toBeDisabled();
      await capture(page, `mobile-manual-invalid-${theme}.png`);
      await form.getByRole('button', { name: 'Close', exact: true }).click();
      await expect(form).toBeHidden();

      await captureMore(page);
    });
  });
}

/**
 * Whether the app being captured has a state yet. pr-screenshots.yml runs the
 * head's scenarios against the base branch's app too (the "before" run), and
 * a state a PR introduces does not exist there: its scenario is left out of
 * that run instead of failing the whole capture. The head's run always
 * registers it, and fails if the control is missing.
 */
const appDirectory = resolve(process.env.COVAULT_SCREENSHOT_APP_DIR ?? process.cwd());
const capturedAppHas = (sourceFile: string) =>
  appDirectory === resolve(process.cwd()) || existsSync(join(appDirectory, sourceFile));
const capturedAppSource = (sourceFile: string) => {
  const path = join(appDirectory, sourceFile);
  return existsSync(path) ? readFileSync(path, 'utf8') : '';
};

// Older forms turn splitting on with a Split button; newer ones split on the
// second vault tap. The base run of a PR may be either, so the taps follow
// the app being captured.
const SPLIT_TAPS = capturedAppSource('app/components/transactions/TransactionForm/TransactionForm.tsx')
  .includes('Select a second vault to split') ? ['Leisure'] : ['Split', 'Leisure'];

// Both states arrive with split purchases (SplitSlider.tsx).
if (capturedAppHas('app/components/common/SplitSlider.tsx')) {
  // A shop the household has filed under two categories: Review offers both as
  // one-tap buttons instead of a single Accept for whichever is more common.
  test.describe('dark PR screenshots of a shop filed two ways', () => {
    test.use({ screenshotTheme: 'dark' });

    test('captures the Review row offering both categories', async ({ page }) => {
      await page.route(/\/mock-supabase\/rest\/v1\/overrides(?:\?|$)/, async route => {
        if (route.request().method() !== 'GET') {
          await route.fallback();
          return;
        }
        await route.fulfill({ status: 200, json: [
          { id: 'rule-leisure', proper_name: 'Corner Cafe', match_key: 'cornercafe', match_type: 'exact',
            category_id: 'Leisure', updated_at: '2026-01-10T12:00:00.000Z' },
          { id: 'rule-groceries', proper_name: 'Corner Cafe', match_key: 'cornercafe', match_type: 'exact',
            category_id: 'Groceries', updated_at: '2026-01-11T12:00:00.000Z' },
        ] });
      });
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Groceries', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Open review', exact: true }).click();
      // The rules card lists the shop too, so wait on the row's own menu button.
      await expect(page.getByRole('button', { name: 'More actions for Corner Cafe', exact: true })).toBeVisible();
      await capture(page, 'mobile-review-mixed-shop-dark.png');

      // Split opens with both of the shop's answers picked, at half and half.
      await page.getByRole('button', { name: 'Split Corner Cafe between categories', exact: true }).click();
      await expect(page.getByRole('slider', { name: /^Split between / })).toBeVisible();
      await capture(page, 'mobile-review-split-dark.png');
    });
  });

  // One purchase divided between two vaults in the manual entry form.
  test.describe('light PR screenshots of a split entry', () => {
    test.use({ screenshotTheme: 'light' });

    test('captures the form with the split slider', async ({ page }) => {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Groceries', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Add transaction', exact: true }).click();
      const form = page.getByRole('dialog', { name: 'Manual entry', exact: true });
      await form.getByLabel('Amount', { exact: true }).fill('67.50');
      await form.getByRole('combobox', { name: 'Vendor' }).fill('Superstore');
      await form.getByRole('button', { name: 'Groceries', exact: true }).click();
      for (const name of SPLIT_TAPS) await form.getByRole('button', { name, exact: true }).click();
      const slider = form.getByRole('slider', { name: 'Split between Groceries and Leisure' });
      await expect(slider).toBeVisible();
      await slider.scrollIntoViewIfNeeded();
      await capture(page, 'mobile-manual-split-light.png');
    });
  });
}


// "Auto filed while you were gone", over the dashboard after an hour away.
if (capturedAppHas('app/components/Dashboard/AutoFiledWhileAwayModal.tsx')) {
  test.describe('dark PR screenshots of the while-you-were-gone card', () => {
    test.use({ screenshotTheme: 'dark' });

    test('captures the card listing what filed itself', async ({ page }) => {
      const now = Date.parse('2026-01-15T12:00:00.000Z');
      const userId = '00000000-0000-4000-8000-000000000101';
      await page.addInitScript(({ userId, leftAt }) => {
        localStorage.setItem(`covault_left_at_v1:${userId}`, String(leftAt));
      }, { userId, leftAt: now - 60 * 60_000 });
      await page.route(/\/mock-supabase\/rest\/v1\/transactions(?:\?|$)/, async route => {
        if (route.request().method() !== 'GET') {
          await route.fallback();
          return;
        }
        const filed = (id: string, vendor: string, amount: number, budget: string, minutesAgo: number) => ({
          id, user_id: userId, vendor, amount, date: '2026-01-15',
          created_at: new Date(now - minutesAgo * 60_000).toISOString(), budget, type: 'Automatic',
          recur: 'One-time', source: 'notification', is_projected: false,
          caught_cleared: true, auto_filed: true, confidence: 0.96,
        });
        await route.fulfill({ status: 200, json: [
          filed('00000000-0000-4000-8000-000000000201', 'Safeway', 36.52, 'Groceries', 40),
          filed('00000000-0000-4000-8000-000000000202', "McDonald's", 6.5, 'Leisure', 25),
        ] });
      });
      await page.goto('/');
      await expect(page.getByText('Auto filed while you were gone', { exact: true })).toBeVisible();
      await capture(page, 'mobile-away-dark.png');
    });
  });
}

// Opened when the account cannot be reached and nothing is remembered of it.
if (capturedAppHas('app/components/common/AccountUnreachable.tsx')) {
  test.describe('dark PR screenshots of an account that could not be loaded', () => {
    test.use({ screenshotTheme: 'dark' });

    test('captures the screen offering another try', async ({ page }) => {
      await page.route(/\/mock-supabase\/rest\/v1\/(?!rpc\/server_now)/, route => route.abort('internetdisconnected'));
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Couldn’t load your account', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Try again', exact: true })).toBeEnabled();
      await capture(page, 'mobile-account-unreachable-dark.png');
    });
  });
}
