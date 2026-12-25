// STOP-01: runs in progress that the stop switch covers (hub/src/dispatch/stop-runs.ts).
//
//   GET  /api/automation/running       - the caller's covered runs
//   POST /api/automation/running/stop  - interrupt them; NO step-up (it only stops work)
//
// Own account only: an admin's global stop refuses everyone's new work, but this never touches
// another user's run.

import { Hono } from 'hono'
import { listRunningRuns, stopRunningRuns } from '../dispatch/stop-runs.ts'

type Env = { Variables: { userId: string } }

export const automationRunningApi = new Hono<Env>()

automationRunningApi.get('/running', async (c) => {
  return c.json({ runs: await listRunningRuns(c.get('userId')) })
})

automationRunningApi.post('/running/stop', async (c) => {
  const userId = c.get('userId')
  const out = await stopRunningRuns(userId)
  console.log(`[automation-api] audit actor=${userId} action=stop_running_runs stopped=${out.stopped.length} left=${out.left.length}`)
  return c.json(out)
})
