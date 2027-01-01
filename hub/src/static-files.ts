// The built SPA. Bun.serve answers these itself, outside the Hono app, so the
// security headers have to be added here too.
import { join, resolve, sep } from 'path'
import { securityHeaderValues } from './middleware/security-headers'

/** Serve `pathname` from `webDist`, falling back to index.html for SPA routes. */
export async function serveStatic(pathname: string, webDist: string): Promise<Response> {
  try {
    return await serveFile(pathname, webDist)
  } catch {
    // A malformed escape, a null byte or an over-long name. Bun's own error
    // response would go out without the security headers.
    return new Response('bad request', { status: 400, headers: securityHeaderValues() })
  }
}

async function serveFile(pathname: string, webDist: string): Promise<Response> {
  const security = securityHeaderValues()
  const respond = (body: ConstructorParameters<typeof Response>[0], status: number, extra: Record<string, string> = {}) =>
    new Response(body, { status, headers: { ...security, ...extra } })

  // Path traversal protection (M4 fix).
  const requestedPath = decodeURIComponent(pathname)
  const root = resolve(webDist)
  const filePath = resolve(root, requestedPath === '/' ? 'index.html' : requestedPath.slice(1))
  // The separator matters: `dist-old` also starts with `dist`.
  if (filePath !== root && !filePath.startsWith(root + sep)) return respond('forbidden', 403)

  // Cache policy: hashed /assets/* are content-addressed → cache forever;
  // index.html and other HTML must revalidate so deploys land immediately
  // instead of leaving browsers pinned to old bundle hashes.
  const isHtml = filePath.endsWith('.html') || requestedPath === '/'
  const isHashedAsset = requestedPath.startsWith('/assets/')
  const cacheHeaders: Record<string, string> = isHtml
    ? { 'Cache-Control': 'no-cache, no-store, must-revalidate' }
    : isHashedAsset
      ? { 'Cache-Control': 'public, max-age=31536000, immutable' }
      : {}

  const file = Bun.file(filePath)
  if (await file.exists()) return respond(file, 200, cacheHeaders)

  // SPA fallback — always index.html → no-cache
  const indexFile = Bun.file(join(webDist, 'index.html'))
  if (await indexFile.exists()) {
    return respond(indexFile, 200, { 'Cache-Control': 'no-cache, no-store, must-revalidate' })
  }

  return respond('not found', 404)
}
