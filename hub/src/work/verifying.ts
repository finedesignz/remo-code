/**
 * Work items this hub process is pushing, checking or publishing right now. The reaper leaves them
 * alone: timing one out mid-publish would deploy a client site and record nothing. In memory on
 * purpose, so a row left `verifying` by a restart is still reaped.
 */
export const verifyingNow = new Set<string>()
