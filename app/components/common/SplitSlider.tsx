// app/components/common/SplitSlider.tsx
//
// Divides one purchase between two categories by dragging the fill.
//
// The bar is the purchase. The left fill is the first category in its own
// colour, the rest is the second, and the handle sits where they meet. It is a
// ballpark on purpose: the share moves in whole dollars, the second category
// takes whatever is left (cents included), and there is nothing to type.
//
// Motion. While a finger is down the fill follows it exactly, with no easing —
// anything else reads as lag. On release it settles onto the whole dollar the
// labels already show, on the app's one clock (320ms, the shared curve), so the
// settle matches every other movement in the same sheet. Only `transform` ever
// animates: the fill is scaled and the handle translated, never resized or
// re-positioned, so nothing is laid out again on any frame.
//
// It is a slider to assistive technology, too: arrow keys move a dollar, Page
// Up and Page Down ten, and the value is read out as both shares.
//
// A shared control, so it takes everything through props and knows nothing of
// where the purchase came from.

import type React from 'react';
import { useCallback, useRef, useState } from 'react';
import { splitRange, splitShares } from '../../lib/transactions/splitPurchase';
import { formatCurrency } from '../../lib/money/formatCurrency';

export interface SplitSide {
  name: string;
  color: string;
  icon?: React.ReactNode;
}

interface SplitSliderProps {
  /** The full charge. */
  total: number;
  first: SplitSide;
  second: SplitSide;
  /** The first category's share, in whole dollars. */
  value: number;
  onChange: (firstDollars: number) => void;
  disabled?: boolean;
}

const money = formatCurrency;

const SplitSlider: React.FC<SplitSliderProps> = ({
  total,
  first,
  second,
  value,
  onChange,
  disabled = false,
}) => {
  const trackRef = useRef<HTMLDivElement>(null);
  /** Where the finger is, as a share of the bar, while one is down. */
  const [dragFraction, setDragFraction] = useState<number | null>(null);

  const range = splitRange(total);
  const shares = splitShares(total, value);

  const fractionFor = useCallback(
    (clientX: number) => {
      const track = trackRef.current;
      if (!track || !range) return null;
      const box = track.getBoundingClientRect();
      if (box.width <= 0) return null;
      const raw = (clientX - box.left) / box.width;
      // Held inside what the dollars allow, so the fill never shows a share
      // the labels cannot.
      return Math.min(range.max / total, Math.max(range.min / total, raw));
    },
    [range, total],
  );

  const follow = useCallback(
    (clientX: number) => {
      const fraction = fractionFor(clientX);
      if (fraction == null) return;
      setDragFraction(fraction);
      const dollars = Math.round(fraction * total);
      if (dollars !== value) onChange(dollars);
    },
    [fractionFor, onChange, total, value],
  );

  if (!range || !shares) return null;

  const settledFraction = shares.first / total;
  const fraction = dragFraction ?? settledFraction;
  const dragging = dragFraction !== null;

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    follow(e.clientX);
  };
  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return;
    follow(e.clientX);
  };
  const release = () => setDragFraction(null);

  const step = (delta: number) => {
    const next = Math.min(range.max, Math.max(range.min, shares.first + delta));
    if (next !== shares.first) onChange(next);
  };
  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const keys: Record<string, () => void> = {
      ArrowLeft: () => step(-1),
      ArrowDown: () => step(-1),
      ArrowRight: () => step(1),
      ArrowUp: () => step(1),
      PageDown: () => step(-10),
      PageUp: () => step(10),
      Home: () => onChange(range.min),
      End: () => onChange(range.max),
    };
    const run = keys[e.key];
    if (!run) return;
    e.preventDefault();
    run();
  };

  // Eased onto the dollar on release, never while following a finger.
  const settle = dragging ? '' : 'transition-transform dialog-transition';

  return (
    <div className="space-y-2.5">
      <div className="flex items-end justify-between gap-3 px-1">
        {shareLabel(first, shares.first, 'left')}
        {shareLabel(second, shares.second, 'right')}
      </div>

      <div
        ref={trackRef}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label={`Split between ${first.name} and ${second.name}`}
        aria-valuemin={range.min}
        aria-valuemax={range.max}
        aria-valuenow={shares.first}
        aria-valuetext={`${money(shares.first)} ${first.name}, ${money(shares.second)} ${second.name}`}
        aria-disabled={disabled || undefined}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={release}
        onPointerCancel={release}
        onLostPointerCapture={release}
        onKeyDown={handleKeyDown}
        // Vertical drags still scroll the sheet; sideways ones move the fill.
        style={{ touchAction: 'pan-y' }}
        className={`relative h-11 rounded-full outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 ${disabled ? 'opacity-40' : 'cursor-pointer'}`}
      >
        <div
          className="absolute inset-y-1.5 inset-x-0 overflow-hidden rounded-full shadow-inner"
          style={{ backgroundColor: second.color }}
        >
          <div
            className={`absolute inset-0 origin-left ${settle}`}
            style={{ backgroundColor: first.color, transform: `scaleX(${fraction})` }}
          />
        </div>
        {/* The wrapper spans the bar, so translating it by a share of its own
            width puts the handle at that share of the bar. */}
        <div
          aria-hidden="true"
          className={`pointer-events-none absolute inset-0 ${settle}`}
          style={{ transform: `translateX(${fraction * 100}%)` }}
        >
          <div className="absolute top-1/2 left-0 h-9 w-9 -translate-x-1/2 -translate-y-1/2 rounded-full border border-slate-200 bg-white shadow-lg dark:border-slate-600 dark:bg-slate-100" />
        </div>
      </div>
    </div>
  );
};

/** One side's name and share, above its end of the bar. */
function shareLabel(side: SplitSide, amount: number, align: 'left' | 'right') {
  return (
    <div className={`flex min-w-0 flex-col ${align === 'right' ? 'items-end text-right' : 'items-start'}`}>
      <span className={`flex min-w-0 items-center gap-1.5 text-[11px] font-semibold tracking-wide text-slate-600 dark:text-slate-400 ${align === 'right' ? 'flex-row-reverse' : ''}`}>
        <span aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: side.color }} />
        {side.icon && <span aria-hidden="true" className="flex h-3.5 w-3.5 shrink-0 items-center justify-center">{side.icon}</span>}
        <span className="truncate">{side.name}</span>
      </span>
      <span className="text-xl font-black tracking-tighter tabular-nums text-slate-700 dark:text-slate-100">
        {money(amount)}
      </span>
    </div>
  );
}

export default SplitSlider;
