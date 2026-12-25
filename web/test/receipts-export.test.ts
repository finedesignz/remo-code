/** The CSV download asks for the types and period on screen and reports a cut-off file. */
import { expect, mock, test } from 'bun:test'
import { GlobalRegistrator } from '@happy-dom/global-registrator'

if (!(globalThis as any).document) GlobalRegistrator.register()
const asked: Array<{ url: string; opts: any }> = []
let answer = new Response('at\r\n')
mock.module('../src/lib/api', () => ({
  hubFetch: async (_t: any, url: string, opts: any) => {
    asked.push({ url, opts })
    return answer
  },
}))
const { downloadReceipts } = await import('../src/lib/receipts')

test('asks for the filtered CSV and reports truncation', async () => {
  answer = new Response('at\r\n', {
    headers: { 'content-disposition': 'attachment; filename="remo-receipts-2026-12-25.csv"', 'x-receipts-truncated': 'true' },
  })
  expect(await downloadReceipts('t', { kinds: ['heal', 'limit'], days: 7 })).toEqual({ truncated: true })
  expect(asked[0]).toEqual({ url: '/api/receipts/export?days=7&kinds=heal%2Climit', opts: { raw: true } })
  expect(document.querySelector('a[download]')).toBeNull()
})

test('a refused export throws', async () => {
  answer = new Response('', { status: 401 })
  await expect(downloadReceipts('t', { kinds: [], days: 30 })).rejects.toThrow('HTTP 401')
})
