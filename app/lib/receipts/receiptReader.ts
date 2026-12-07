// app/lib/receipts/receiptReader.ts
//
// Asking the phone to read a receipt photo (CovaultReceiptPlugin.java), and
// turning what it saw into a total, a date and a shop (receiptParse.ts).
//
// Resolves null whenever reading is not possible — in a browser, before the
// phone has fetched its text-reading model, or when the plugin is missing
// from an older install that has not taken the APK update yet. Null is an
// ordinary answer: the receipt is still attached, and the person types the
// purchase in themselves.

import { Capacitor, registerPlugin } from '@capacitor/core';
import { log } from '../observability/log';
import { blobToBase64 } from './receiptImage';
import { readReceipt, type ReceiptLine, type ReceiptReading } from './receiptParse';

interface CovaultReceiptPlugin {
  readText(options: { image: string }): Promise<{ available: boolean; lines: ReceiptLine[] }>;
}

const plugin = Capacitor.isNativePlatform()
  ? registerPlugin<CovaultReceiptPlugin>('CovaultReceipt')
  : null;

export async function readReceiptPhoto(photo: Blob, today: string): Promise<ReceiptReading | null> {
  if (!plugin) return null;
  try {
    const result = await plugin.readText({ image: await blobToBase64(photo) });
    if (!result.available || !Array.isArray(result.lines) || result.lines.length === 0) return null;
    const reading = readReceipt(result.lines, today);
    return reading.total === null && reading.date === null && reading.shop === null ? null : reading;
  } catch (e) {
    log.warn('[receipts] the phone could not read the receipt', e);
    return null;
  }
}
