/** TENANT-04: a socket whose account is disabled, or cannot be checked, is closed. */
import { describe, expect, mock, test } from 'bun:test'

let lookup: () => Promise<boolean> = async () => false
mock.module('../src/db/accounts-dal', () => ({ isAccountDisabled: () => lookup() }))

const { closedForDisabledAccount } = await import('../src/ws/refuse-disabled.ts')

async function run() {
  const closed: string[] = []
  const ws = { close: (code: number, reason: string) => closed.push(`${code}:${reason}`) } as any
  return { stop: await closedForDisabledAccount(ws, 'u1'), closed }
}

describe('closedForDisabledAccount', () => {
  test('leaves an enabled account open', async () => {
    lookup = async () => false
    expect(await run()).toEqual({ stop: false, closed: [] })
  })
  test('closes a disabled account', async () => {
    lookup = async () => true
    expect(await run()).toEqual({ stop: true, closed: ['4003:account_disabled'] })
  })
  test('closes when the lookup throws', async () => {
    lookup = async () => { throw new Error('db down') }
    expect(await run()).toEqual({ stop: true, closed: ['1011:account_check_failed'] })
  })
})
