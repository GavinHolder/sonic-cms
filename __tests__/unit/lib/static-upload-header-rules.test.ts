import { describe, it, expect, vi } from 'vitest'
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
import { modifyRouteRegex } from 'next/dist/lib/redirect-status'
import { checkCustomRoutes } from 'next/dist/lib/load-custom-routes'
import nextConfig from '@/next.config'
import {
  SAFE_UPLOAD_EXTENSIONS,
  DOWNLOAD_ONLY_HEADERS,
  staticUploadHeaderRules,
  type HeaderRule,
} from '@/lib/media/serve-headers'
import { bestTimeMs } from '../../helpers/best-time'

// Files under public/uploads and public/images/uploads that exist when the server starts are
// served by Next's static handler, so their protective headers come from next.config.ts
// headers(). These tests compile the configured `source` patterns the same way Next's router
// does (next/dist/server/lib/router-utils/filesystem.js, buildCustomRoute: getPathMatch with
// strict + removeUnnamedParams + sensitive:false + modifyRouteRegex) and check, URL by URL,
// which headers a request would get.

const NOSNIFF = { 'X-Content-Type-Options': 'nosniff' }
const DOWNLOAD = { ...NOSNIFF, ...DOWNLOAD_ONLY_HEADERS }

function compile(rule: HeaderRule) {
  return getPathMatch(rule.source, {
    strict: true,
    removeUnnamedParams: true,
    sensitive: false,
    regexModifier: (regex: string) => modifyRouteRegex(regex),
  })
}

/** Headers Next would add for `pathname`, applying every matching rule in order. */
function headersFor(rules: HeaderRule[], pathname: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const rule of rules) {
    if (!compile(rule)(pathname)) continue
    for (const { key, value } of rule.headers) out[key] = value
  }
  return out
}

async function configuredRules(): Promise<HeaderRule[]> {
  return (await nextConfig.headers!()) as HeaderRule[]
}

describe('next.config.ts headers()', () => {
  it('keeps every existing no-cache rule, first and unchanged', async () => {
    const rules = await configuredRules()
    const existing = [
      '/flexible-designer.html',
      '/volt-designer.html',
      '/flexible-render-rules.js',
      '/flexible-breakpoint-rules.js',
      '/volt-glass-rules.js',
      '/volt-layer-order-rules.js',
      '/volt-slots-rules.js',
    ]
    expect(rules.slice(0, existing.length)).toEqual(
      existing.map((source) => ({ source, headers: [{ key: 'Cache-Control', value: 'no-cache' }] }))
    )
    for (const source of existing) {
      expect(headersFor(rules, source)).toEqual({ 'Cache-Control': 'no-cache' })
    }
  })

  it('adds exactly the upload rules from lib/media/serve-headers.ts and nothing else', async () => {
    const rules = await configuredRules()
    expect(rules.slice(7)).toEqual(staticUploadHeaderRules())
    expect(rules).toHaveLength(7 + 2)
  })

  it('passes Next\'s own validation of custom header routes', async () => {
    const exit = vi.spyOn(process, 'exit').mockImplementation(((code?: number) => {
      throw new Error(`process.exit(${code})`)
    }) as never)
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const rules = await configuredRules()
    try {
      expect(() => checkCustomRoutes(rules as never, 'header')).not.toThrow()
      expect(error).not.toHaveBeenCalled()
    } finally {
      exit.mockRestore()
      error.mockRestore()
    }
  })
})

describe('upload header rules — which URLs get which headers', () => {
  const rules = staticUploadHeaderRules()
  const SAFE = ['webp', 'jpg', 'jpeg', 'png', 'gif', 'ico', 'avif', 'mp4', 'webm', 'pdf', 'glb']
  const pct = (text: string) =>
    Array.from(text, (ch) => `%${ch.charCodeAt(0).toString(16).padStart(2, '0')}`).join('')

  it('the safe list is the agreed one, defined once in lib/media/serve-headers.ts', () => {
    expect([...SAFE_UPLOAD_EXTENSIONS].sort()).toEqual([...SAFE].sort())
  })

  const untouched = [
    '/',
    '/about',
    '/uploads',
    '/images',
    '/images/uploads',
    '/images/logo.svg',
    '/images/icons/a.svg',
    '/logo.svg',
    '/page.shtml',
    '/flexible-designer.html',
    '/flexible-render-rules.js',
    '/_next/static/chunks/main.js',
    '/_next/static/css/app.css',
    '/api/media/upload',
    '/api/uploads/a.svg',
    '/admin/uploads/a.svg',
    '/my-uploads/a.svg',
    '/uploadsx/a.svg',
    '/xuploads/a.svg',
    '/images/uploadsx/a.svg',
    '/static/images/uploads/a.svg',
    '/favicon.ico',
    '/robots.txt',
    '/sitemap.xml',
    '/noext',
  ]
  it.each(untouched)('%s → no headers (outside the two upload folders)', (url) => {
    expect(headersFor(rules, url)).toEqual({})
  })

  const safe = [
    ...SAFE.flatMap((ext) => [
      `/uploads/a.${ext}`,
      `/images/uploads/a.${ext}`,
      `/uploads/a.${ext.toUpperCase()}`,
      `/images/uploads/nested/deep/a.${ext[0].toUpperCase()}${ext.slice(1)}`,
      // percent-encoded dot and/or extension: the decoded file really has this extension
      `/uploads/a%2E${ext}`,
      `/uploads/a%2e${ext.toUpperCase()}`,
      `/uploads/a.${pct(ext)}`,
      `/images/uploads/a${pct('.' + ext.toUpperCase())}`,
    ]),
    '/uploads/1733300000000-ab12cd.png',
    '/uploads/thumb-1733300000000-ab12cd.jpg',
    '/uploads/volt-3d/cma1b2c3_v1.glb',
    '/uploads/my%20photo.png',
    '/uploads/a.svg.png',
    '/uploads/a.shtml.png',
    '/uploads/a.html.pdf',
    '/uploads/html/a.png',
    '/uploads/.png',
    '/images/uploads/logo-1733300000000.webp',
    '/images/uploads/clip-1733300000000.mp4',
    '/images/uploads/doc-1733300000000.pdf',
    '/images/uploads/favicon.ico',
    '/images/uploads/nested/deep/a.webp',
    '/Images/Uploads/a.png',
    '/%75ploads/a.png',
    '/uploads%2Fa.png',
    '/images%2Fuploads%2Fa.webp',
  ]
  it.each(safe)('%s → nosniff only (type, caching and ranges left to the static handler)', (url) => {
    expect(headersFor(rules, url)).toEqual(NOSNIFF)
  })

  const download = [
    ...[
      'svg', 'svgz', 'html', 'htm', 'xhtml', 'xml', 'js', 'mjs', 'css', 'upload',
      'shtml', 'xht', 'xsl', 'xslt', 'xsd', 'rdf', 'rss', 'atom', 'mathml', 'mml', 'wasm', 'json', 'txt',
      'php', 'swf', 'jar', 'hta', 'blend', 'mov', 'tiff', 'zip', 'woff2', 'pn', 'pngx', 'xpng', 'jp',
    ].flatMap((ext) => [
      `/uploads/a.${ext}`,
      `/images/uploads/a.${ext}`,
      `/uploads/a.${ext.toUpperCase()}`,
      `/images/uploads/nested/deep/a.${ext[0].toUpperCase()}${ext.slice(1)}`,
      `/uploads/a.png.${ext}`,
      `/uploads/a%2E${ext}`,
      `/uploads/a.${pct(ext)}`,
    ]),
    // no extension, trailing dot, dotfiles, the folder itself
    '/uploads/noext',
    '/images/uploads/noext',
    '/uploads/a.',
    '/uploads/a.png.',
    '/uploads/a.png/',
    '/uploads/png',
    '/uploads/apng',
    '/uploads/.svg',
    '/uploads/',
    '/images/uploads/',
    '/uploads/a.png/b',
    '/uploads/a.png%2Fb.svg',
    '/uploads/a.png%00.svg',
    '/uploads/a.svg%00.png%00',
    '/uploads/a.png%20',
    '/uploads/a.png;.svg',
    '/uploads/x-1733300000000.upload',
    '/UPLOADS/a.svg',
    '/Images/Uploads/a.Html',
    '/uploads/a.SvG',
    // percent-encoded prefix forms (Next matches on the raw path but serves by the decoded one)
    '/%75ploads/a.svg',
    '/u%70loads/a.svg',
    '/%75%70%6c%6f%61%64%73/a.svg',
    '/uploads%2Fa.svg',
    '/uploads%2fa.shtml',
    '/%69mages/uploads/a.svg',
    '/images%2Fuploads%2Fa.svg',
    '/images/%75ploads/a%2Esvg',
    '/uploads/my%20logo.svg',
    // double-encoded "safe" endings decode to something that is not a safe extension
    '/uploads/a%252Epng',
    '/uploads/a.%2570ng',
  ]
  it.each(download)('%s → sandboxed download', (url) => {
    expect(headersFor(rules, url)).toEqual(DOWNLOAD)
  })

  it('the download headers are an inert type, an attachment and a sandbox', () => {
    expect(DOWNLOAD).toEqual({
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    })
  })

  it('never sets a Content-Type or CSP for the safe types (served byte-for-byte as before)', () => {
    for (const ext of SAFE) {
      for (const prefix of ['/uploads', '/images/uploads']) {
        expect(Object.keys(headersFor(rules, `${prefix}/a.${ext}`))).toEqual(['X-Content-Type-Options'])
      }
    }
  })

  it('matches very long hostile paths in linear time', () => {
    const matchers = rules.map(compile)
    const MB = 1024 * 1024
    const paths = [
      '/uploads/' + 'a'.repeat(MB),
      '/uploads/' + '.'.repeat(MB),
      '/uploads/' + '.png'.repeat(MB / 4) + 'x',
      '/uploads/' + '%2e'.repeat(MB / 3) + 'svg',
      '/uploads/' + '.p'.repeat(MB / 2),
      '/images/uploads/' + 'a.png/'.repeat(MB / 6),
      '/' + 'uploads/'.repeat(MB / 8),
      '/' + '%75'.repeat(MB / 3),
    ]
    for (const match of matchers) match('/uploads/warm.png')
    for (const path of paths) {
      // Fastest of a few runs: a busy machine only adds time, backtracking is slow every time.
      const ms = bestTimeMs(() => { for (const match of matchers) match(path) }, 50)
      expect(ms, path.slice(0, 24)).toBeLessThan(50)
    }
  })

  it('sources stay well under Next\'s 4096-character built-regex limit', () => {
    for (const rule of rules) expect(rule.source.length).toBeLessThan(2500)
  })
})
