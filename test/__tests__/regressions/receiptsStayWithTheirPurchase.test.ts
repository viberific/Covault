/**
 * A receipt belongs to one purchase, and only that one.
 *
 *   - Saved only when an edit says something about it, so an ordinary edit
 *     never names a column an older database lacks; null takes one off.
 *   - Never copied onto a projected occurrence of a subscription.
 *   - Its photo is removed only after the row stops pointing at it: on a
 *     replaced or removed receipt, on a deleted purchase, and before an
 *     account is deleted (the database cannot remove Storage files).
 *   - The phone build carries the text reader: the plugin registered, its
 *     library applied, the model asked for at install, and the Play build
 *     still able to open the camera.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { toSupabaseTransaction } from '../../../app/lib/api/transactionMappers';
import { generateProjectedTransactions } from '../../../app/lib/transactions/projectedTransactions';
import { Recurrence, TransactionLabel, type Transaction } from '../../../app/types';
import { toPlayManifest } from '../../../scripts/play-manifest.mjs';

const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(resolve(root, p), 'utf8');

const row: Transaction = {
  id: 'tx-1',
  user_id: 'u1',
  vendor: 'Netflix',
  amount: 18.99,
  date: '2026-10-05T12:00:00.000Z',
  budget_id: 'budget:leisure',
  recurrence: Recurrence.MONTHLY,
  label: TransactionLabel.MANUAL,
  is_projected: false,
  created_at: '2026-10-05T12:00:00.000Z',
};

const budgets = [{ id: 'budget:leisure', name: 'Leisure' }];

describe('what is written', () => {
  it('leaves the column out unless the edit mentions the receipt', () => {
    expect(toSupabaseTransaction(row, budgets)).not.toHaveProperty('receipt_path');
    expect(toSupabaseTransaction({ ...row, receipt_path: 'u1/a.jpg' }, budgets)).toMatchObject({ receipt_path: 'u1/a.jpg' });
    expect(toSupabaseTransaction({ ...row, receipt_path: null }, budgets)).toMatchObject({ receipt_path: null });
  });

  it('never gives a subscription’s later months the first month’s receipt', () => {
    const projected = generateProjectedTransactions([{ ...row, receipt_path: 'u1/a.jpg' }], '2026-12-07');
    expect(projected.length).toBeGreaterThan(0);
    expect(projected.every((p) => p.receipt_path === undefined)).toBe(true);
  });
});

describe('when a photo is removed', () => {
  const ops = read('app/data/useTransactionOps.ts');

  it('after an edit has saved without it', () => {
    const afterSave = ops.slice(ops.indexOf('saved = true;'));
    expect(afterSave.indexOf('removeReceipts([originalTx.receipt_path])')).toBeGreaterThan(-1);
    expect(ops.indexOf('removeReceipts([originalTx.receipt_path])')).toBeGreaterThan(ops.indexOf('saved = true;'));
  });

  it('after the purchase itself is deleted', () => {
    expect(ops).toContain('void removeReceipts(plan.remove.map(t => t.receipt_path));');
    expect(ops.indexOf('void removeReceipts(plan.remove')).toBeGreaterThan(ops.indexOf("{ method: 'DELETE' }"));
  });

  it('before the account is deleted, and the deletion stops if it could not', () => {
    const app = read('App.tsx');
    const handler = app.slice(app.indexOf('const handleDeleteAccount'), app.indexOf("callRpc<null>('delete_own_account'"));
    expect(handler).toContain('if (!(await removeAllReceipts(scope.userId))) {');
    expect(handler).toContain('return;');
  });
});

describe('the phone build', () => {
  it('registers the text reader and applies its library', () => {
    expect(read('native/android/MainActivity.java')).toContain('registerPlugin(CovaultReceiptPlugin.class);');
    expect(read('native/android/dependencies.gradle')).toContain("'com.google.android.gms:play-services-mlkit-text-recognition:");
    const sync = read('scripts/sync-android.sh');
    expect(sync).toContain('cp -v "$CUSTOM_DIR/dependencies.gradle" "$ANDROID_DIR/app/covault-dependencies.gradle"');
    expect(sync).toContain(`apply from: 'covault-dependencies.gradle'`);
  });

  it('asks for the text model at install', () => {
    expect(read('native/android/AndroidManifest.xml')).toMatch(
      /android:name="com\.google\.mlkit\.vision\.DEPENDENCIES"\s+android:value="ocr"/,
    );
  });

  it('lets the Play build open the camera for a receipt', () => {
    const played: string = toPlayManifest(read('native/android/AndroidManifest.xml'));
    expect(played).toContain('<action android:name="android.media.action.IMAGE_CAPTURE" />');
  });
});
