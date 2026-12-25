/** Stopping runs already in progress: what the card offers, what the confirmation names, and when it asks. */
import { describe, expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { StopRunningDialog, StopRunningView, anythingStopped, type RunningRun } from '../src/components/StopRunningRuns'

const run = (over: Partial<RunningRun>): RunningRun => ({
  session_id: 'abcdef1234', session_name: 'app', task_name: null, left: null, ...over,
})
const view = (running: RunningRun[], note: string | null = null) =>
  renderToStaticMarkup(createElement(StopRunningView, { running, note, error: null, busy: false, onStop: () => {} }))

describe('StopRunningView', () => {
  test('shows nothing when no run is in progress', () => {
    expect(view([])).toBe('')
  })

  test('offers to stop only the runs that can be stopped', () => {
    const out = view([run({ task_name: 'nightly' }), run({ session_id: 'b', session_name: 'mine', left: 'in_use' })])
    expect(out).toContain('2 runs still in progress')
    expect(out).toContain('aria-label="Stop 1 run"')
  })

  test('has no stop button when every run is left running, and says why', () => {
    const out = view([run({ left: 'in_use' })])
    expect(out).not.toContain('<button')
    expect(out).toContain('you are using this session')
  })
})

test('the confirmation names what will be stopped and what will not', () => {
  const out = renderToStaticMarkup(
    createElement(StopRunningDialog, {
      running: [run({ task_name: 'nightly' }), run({ session_id: 'b', session_name: 'mine', left: 'terminal' })],
    }),
  )
  expect(out).toContain('<li>nightly</li>')
  expect(out).not.toContain('<li>mine</li>')
  expect(out).toContain('mine (terminal session)')
})

test('runs are only looked for while something is stopped', () => {
  const running = { env: false, global: null, user: null, sessions: [] }
  expect(anythingStopped(null)).toBe(false)
  expect(anythingStopped(running)).toBe(false)
  expect(anythingStopped({ ...running, user: { engaged: true } })).toBe(true)
})
