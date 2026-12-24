import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What the on-device model answers next; null makes it fail to run. */
let reply: string | null = '';
const prompts: string[] = [];

vi.mock('@huggingface/transformers', () => ({
  env: { version: '0.0.0-test', backends: { onnx: { wasm: { wasmPaths: '' } } } },
  pipeline: async () => async (prompt: string) => {
    prompts.push(prompt);
    if (reply === null) throw new Error('out of memory');
    return [{ generated_text: reply }];
  },
}));

import { aiFindRefundMatch, extractWithAI } from '../aiExtractor';

beforeEach(() => {
  reply = '';
  prompts.length = 0;
});

describe('a model that cannot run', () => {
  it('says so, rather than answering that the alert is not a purchase', async () => {
    reply = null;
    await expect(extractWithAI('You spent $12.00 at Blue Door Cafe', ['Leisure'])).rejects.toThrow('out of memory');
  });
});

describe('a shop name the model copied too much of', () => {
  it.each([
    ['Joe Pizza. Total This Week $44.00', 'Joe Pizza'],
    ['Shell, Limit Left $300.00', 'Shell'],
    ['St. Hubert', 'St. Hubert'],
  ])('%s is kept as %s', async (copied, kept) => {
    reply = `Vendor: ${copied}\nCategory: Leisure\nIsTransaction: yes\nConfidence: high\nReason: purchase`;
    // Worded so the rules find no shop of their own and the model's name is used.
    const read = await extractWithAI('Card activity: $12.00', ['Leisure']);
    expect(read.vendor).toBe(kept);
  });
});

describe('which purchase a refund returns', () => {
  const purchases = [
    { id: 'shoes', vendor: 'Sport Chek', amount: 57.74, date: '2026-10-01' },
    { id: 'drill', vendor: 'Canadian Tire', amount: 57.74, date: '2026-10-03' },
    { id: 'food', vendor: 'Safeway', amount: 91.02, date: '2026-10-04' },
  ];

  it('is the one with the same amount and the same name', async () => {
    expect(await aiFindRefundMatch('CANADIAN TIRE #611', 57.74, purchases)).toBe('drill');
  });

  it('is never one of a different amount, whatever the model picks', async () => {
    reply = '1';
    expect(await aiFindRefundMatch('Unknown Shop', 12, purchases)).toBeNull();
    expect(prompts).toHaveLength(0);
  });

  it('is none of them when the model does not answer with a number alone', async () => {
    reply = 'NONE of the 2';
    expect(await aiFindRefundMatch('Unknown Shop', 57.74, purchases)).toBeNull();
    reply = '2';
    expect(await aiFindRefundMatch('Unknown Shop', 57.74, purchases)).toBe('drill');
  });
});
