// app/hooks/useAnimatedNumber.ts
import { useEffect, useRef, useState } from 'react';

/**
 * Tween a number toward its new value instead of snapping.
 *
 * Used for the balance, remaining, and budget totals — the figures that change
 * when a transaction lands. A number that counts is the cheapest way to make a
 * data change feel like something happened rather than a re-render.
 *
 * Deliberately not a spring: money should arrive at its value and stop, not
 * overshoot past it. Overshooting $412.60 to $418 and back reads as a glitch.
 */

/** Ease-out cubic — fast start, gentle landing. */
export function easeOutCubic(t: number): number {
  const clamped = Math.max(0, Math.min(1, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/**
 * Value at `elapsed` ms into a tween. Pure, so the timing curve is testable
 * without a DOM or a clock.
 */
export function tweenValue(from: number, to: number, elapsed: number, durationMs: number): number {
  if (durationMs <= 0 || elapsed >= durationMs) return to;
  if (elapsed <= 0) return from;
  return from + (to - from) * easeOutCubic(elapsed / durationMs);
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

export interface UseAnimatedNumberOptions {
  durationMs?: number;
  /**
   * Skip the tween below this delta. Without it, a rounding-level change
   * triggers a 600ms animation nobody asked for, and rapid small updates queue
   * up into visible stutter.
   */
  minDelta?: number;
}

/**
 * Returns a value that animates toward `target`.
 *
 * Snaps instantly on first render (no count-up from zero when a screen opens —
 * that reads as a loading state), when reduced motion is set, and for changes
 * below `minDelta`.
 */
export function useAnimatedNumber(
  target: number,
  { durationMs = 600, minDelta = 0.01 }: UseAnimatedNumberOptions = {},
): number {
  const [value, setValue] = useState(target);
  const frameRef = useRef<number | null>(null);
  /** The figure on screen, frame by frame: where the next tween starts. */
  const shownRef = useRef(target);
  const startedRef = useRef(false);

  useEffect(() => {
    const safeTarget = Number.isFinite(target) ? target : 0;

    // First value, tiny change, or reduced motion → straight there.
    if (
      !startedRef.current ||
      prefersReducedMotion() ||
      Math.abs(safeTarget - shownRef.current) < minDelta
    ) {
      startedRef.current = true;
      shownRef.current = safeTarget;
      setValue(safeTarget);
      return;
    }

    const from = shownRef.current;
    const startedAt = performance.now();

    const step = () => {
      const elapsed = performance.now() - startedAt;
      const next = tweenValue(from, safeTarget, elapsed, durationMs);
      // Written on every frame, so a change that lands mid-count carries on
      // from the figure being shown. It used to be taken from the last render
      // that changed the target, which made the balance leap back towards an
      // old total before counting to the new one.
      shownRef.current = next;
      setValue(next);
      frameRef.current = elapsed < durationMs ? requestAnimationFrame(step) : null;
    };

    frameRef.current = requestAnimationFrame(step);

    return () => {
      if (frameRef.current != null) {
        cancelAnimationFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, [target, durationMs, minDelta]);

  return value;
}
