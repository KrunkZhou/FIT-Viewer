import type { ChartPoint } from "../model";

export type ValueBounds = { min?: number; max?: number };

/** A missing side uses the visible series together, never a separate range per plot. */
export function sharedValueDomain(
  bounds: ValueBounds,
  plots: readonly { points: readonly ChartPoint[] }[],
): [number, number] | undefined {
  const { min, max } = bounds;
  if (min === undefined && max === undefined) return;
  if (min !== undefined && max !== undefined) return [min, max];
  let low = Infinity,
    high = -Infinity;
  for (const plot of plots) {
    for (const { value } of plot.points) {
      if (value === null || !Number.isFinite(value)) continue;
      low = Math.min(low, value);
      high = Math.max(high, value);
    }
  }
  if (min !== undefined)
    return [
      min,
      high > min
        ? high
        : Math.min(Number.MAX_VALUE, min + Math.max(1, Math.abs(min) * 0.05)),
    ];
  const top = max!;
  return [
    low < top
      ? low
      : Math.max(-Number.MAX_VALUE, top - Math.max(1, Math.abs(top) * 0.05)),
    top,
  ];
}
