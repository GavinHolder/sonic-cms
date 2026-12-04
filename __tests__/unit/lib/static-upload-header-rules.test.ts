import { describe, it, expect, vi } from 'vitest'
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match'
import { modifyRouteRegex } from 'next/dist/lib/redirect-status'
import { checkCustomRoutes } from 'next/dist/lib/load-custom-routes'
import nextConfig from '@/next.config'
import {
  DANGEROUS_EXTENSIONS,
  DOWNLOAD_ONLY_HEADERS,
  staticUploadHeaderRules,
  type HeaderRule,
} from '@/lib/media/serve-headers'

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

  const untouched = [
    '/',
    '/about',
    '/uploads',
    '/images',
    '/images/uploads',
    '/images/logo.svg',
    '/images/icons/a.svg',
    '/logo.svg',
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
  ]
  it.each(untouched)('%s → no headers (outside the two upload folders)', (url) => {
    expect(headersFor(rules, url)).toEqual({})
  })

  const safe = [
    '/uploads/a.png',
    '/uploads/a.jpg',
    '/uploads/a.jpeg',
    '/uploads/a.webp',
    '/uploads/a.gif',
    '/uploads/a.ico',
    '/uploads/a.mp4',
    '/uploads/a.webm',
    '/uploads/a.pdf',
    '/uploads/A.PNG',
    '/uploads/1733300000000-ab12cd.png',
    '/uploads/thumb-1733300000000-ab12cd.jpg',
    '/uploads/volt-3d/cma1b2c3_v1.glb',
    '/uploads/my%20photo.png',
    '/uploads/a.svg.png',
    '/uploads/svg',
    '/uploads/html/a.png',
    '/uploads/a.svgx',
    '/uploads/a.xsvg',
    '/uploads/a.json',
    '/uploads/a.txt',
    '/uploads/a.jsx',
    '/uploads/a.csv',
    '/uploads/noext',
    '/uploads/',
    '/images/uploads/a.png',
    '/images/uploads/logo-1733300000000.webp',
    '/images/uploads/clip-1733300000000.mp4',
    '/images/uploads/doc-1733300000000.pdf',
    '/images/uploads/favicon.ico',
    '/images/uploads/nested/deep/a.webp',
    '/Images/Uploads/a.png',
  ]
  it.each(safe)('%s → nosniff only (type, caching and ranges left to the static handler)', (url) => {
    expect(headersFor(rules, url)).toEqual(NOSNIFF)
  })

  const dangerous = [
    ...DANGEROUS_EXTENSIONS.flatMap((ext) => [
      `/uploads/a.${ext}`,
      `/images/uploads/a.${ext}`,
      `/uploads/a.${ext.toUpperCase()}`,
      `/images/uploads/nested/deep/a.${ext[0].toUpperCase()}${ext.slice(1)}`,
    ]),
    '/uploads/a.png.svg',
    '/uploads/a.SvG',
    '/uploads/.svg',
    '/uploads/x-1733300000000.upload',
    '/UPLOADS/a.svg',
    '/Images/Uploads/a.Html',
    // percent-encoded forms: Next matches rules on the raw path but serves by the decoded one
    '/uploads/a%2Esvg',
    '/uploads/a%2esvg',
    '/uploads/a.%73vg',
    '/uploads/a.%53VG',
    '/uploads/a.s%76g',
    '/uploads/a.sv%67',
    '/uploads/a%2E%73%76%67',
    '/uploads/a.%68tml',
    '/uploads/a.htm%6C',
    '/uploads/a.%6as',
    '/%75ploads/a.svg',
    '/u%70loads/a.svg',
    '/%75%70%6c%6f%61%64%73/a.svg',
    '/uploads%2Fa.svg',
    '/uploads%2fa.svg',
    '/%69mages/uploads/a.svg',
    '/images%2Fuploads%2Fa.svg',
    '/images/%75ploads/a%2Esvg',
    '/uploads/my%20logo.svg',
  ]
  it.each(dangerous)('%s → sandboxed download', (url) => {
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
    for (const ext of ['png', 'jpg', 'jpeg', 'webp', 'gif', 'ico', 'mp4', 'webm', 'pdf']) {
      for (const prefix of ['/uploads', '/images/uploads']) {
        expect(Object.keys(headersFor(rules, `${prefix}/a.${ext}`))).toEqual(['X-Content-Type-Options'])
      }
    }
  })

  it('covers the agreed dangerous extensions', () => {
    expect([...DANGEROUS_EXTENSIONS].sort()).toEqual(
      ['css', 'htm', 'html', 'js', 'mjs', 'svg', 'svgz', 'upload', 'xhtml', 'xml'].sort()
    )
  })

  it('sources stay well under Next\'s 4096-character built-regex limit', () => {
    for (const rule of rules) expect(rule.source.length).toBeLessThan(2000)
  })
})
