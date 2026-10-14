// PTYCAP-09 cap-hit handler. Task 4 ships only the seam; the decision logic
// (anti-recursion first, claim, budget, run, escalate) lands in Task 7.
import type { CapHitEvent } from './types.ts'

export async function handleCapHit(_event: CapHitEvent): Promise<void> {
  // intentionally empty until Task 7
}
