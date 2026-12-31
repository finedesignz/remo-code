import { z } from 'zod'

/**
 * An array capped at `max` items that checks the length BEFORE any item.
 *
 * Plain `z.array(item).max(n)` in zod 3 validates every item even when the array
 * is over the limit, building one error object per bad item, so one request can
 * exhaust memory (GHSA-mrhx-c7xc-m3w5, fixed only in zod 4). Use this for every
 * capped array; `hub/test/zod-bounded-array.test.ts` enforces it.
 */
export function boundedArray<T extends z.ZodTypeAny>(item: T, max: number, min = 0) {
  return z.array(z.unknown()).max(max).pipe(z.array(item).min(min))
}
