import { describe, it, expect } from 'vitest'
import {
  sniffMediaType,
  extensionFor,
  mediaClassOf,
  isQuickTime,
  looksLikeSvg,
  classifyUpload,
  MOV_NOT_SUPPORTED_MESSAGE,
  SNIFF_BYTES,
  type SniffedMediaType,
} from '@/lib/media/sniff'
import {
  ascii,
  concat,
  ebml,
  ftyp,
  realGif,
  realJpeg,
  realPng,
  realWebp,
  HTML,
  MOV,
  MP4,
  PDF,
  PNG_SIGNATURE,
  SVG,
  SVG_WITH_SCRIPT,
  WEBM,
  XML_SVG,
} from '../../helpers/media-fixtures'
import { bestTimeMs } from '../../helpers/best-time'

describe('sniffMediaType — real files', () => {
  it('recognises real PNG, JPEG, WebP and GIF bytes', async () => {
    expect(sniffMediaType(await realPng())).toBe('image/png')
    expect(sniffMediaType(await realJpeg())).toBe('image/jpeg')
    expect(sniffMediaType(await realWebp())).toBe('image/webp')
    expect(sniffMediaType(await realGif())).toBe('image/gif')
  })

  it('recognises both GIF versions', () => {
    expect(sniffMediaType(ascii('GIF87a....'))).toBe('image/gif')
    expect(sniffMediaType(ascii('GIF89a....'))).toBe('image/gif')
  })

  it('recognises MP4 by an allow-listed ftyp brand', () => {
    for (const brand of ['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ']) {
      expect(sniffMediaType(ftyp(brand)), brand).toBe('video/mp4')
    }
    expect(sniffMediaType(MP4)).toBe('video/mp4')
  })

  it('recognises WebM, PDF, AVIF and TIFF', () => {
    expect(sniffMediaType(WEBM)).toBe('video/webm')
    expect(sniffMediaType(PDF)).toBe('application/pdf')
    expect(sniffMediaType(ftyp('avif'))).toBe('image/avif')
    expect(sniffMediaType(Uint8Array.from([0x49, 0x49, 0x2a, 0x00, 8, 0, 0, 0]))).toBe('image/tiff')
    expect(sniffMediaType(Uint8Array.from([0x4d, 0x4d, 0x00, 0x2a, 0, 0, 0, 8]))).toBe('image/tiff')
  })

  it('needs only the first SNIFF_BYTES bytes', async () => {
    for (const bytes of [await realPng(), await realJpeg(), await realWebp(), MP4, WEBM, PDF]) {
      expect(sniffMediaType(bytes.slice(0, SNIFF_BYTES))).toBe(sniffMediaType(bytes))
      expect(sniffMediaType(bytes)).not.toBeNull()
    }
  })

  it('accepts a Node Buffer as well as a plain Uint8Array', async () => {
    expect(sniffMediaType(Buffer.from(await realPng()))).toBe('image/png')
  })
})

describe('sniffMediaType — rejects', () => {
  it('returns null for empty and short input', () => {
    expect(sniffMediaType(new Uint8Array(0))).toBeNull()
    expect(sniffMediaType(Uint8Array.from([0xff]))).toBeNull()
    expect(sniffMediaType(Uint8Array.from([0xff, 0xd8]))).toBeNull()
    expect(sniffMediaType(PNG_SIGNATURE.slice(0, 7))).toBeNull()
    expect(sniffMediaType(ascii('GIF89'))).toBeNull()
    expect(sniffMediaType(ascii('%PDF'))).toBeNull()
    expect(sniffMediaType(ascii('RIFF\0\0\0\0WEB'))).toBeNull()
    expect(sniffMediaType(ftyp('isom').slice(0, 11))).toBeNull()
    expect(sniffMediaType(ftyp('3gp4', ['isom']).slice(0, 18))).toBeNull()
    expect(sniffMediaType(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]))).toBeNull()
  })

  it('returns null for SVG, XML, HTML, script and plain text', () => {
    expect(sniffMediaType(SVG)).toBeNull()
    expect(sniffMediaType(XML_SVG)).toBeNull()
    expect(sniffMediaType(HTML)).toBeNull()
    expect(sniffMediaType(ascii('<script>1</script>'))).toBeNull()
    expect(sniffMediaType(ascii('hello world, this is plain text of some length'))).toBeNull()
    expect(sniffMediaType(concat(Uint8Array.from([0xef, 0xbb, 0xbf]), SVG))).toBeNull()
    expect(sniffMediaType(concat(ascii('   \n'), SVG))).toBeNull()
  })

  it('returns null when the signature is not at offset 0', async () => {
    expect(sniffMediaType(concat(ascii(' '), await realPng()))).toBeNull()
    expect(sniffMediaType(concat(ascii('<!-- -->'), PDF))).toBeNull()
    expect(sniffMediaType(concat(ascii('\n'), MP4))).toBeNull()
  })

  it('returns null for an ftyp box with a brand outside the allow-list', () => {
    for (const brand of ['qt  ', 'heic', 'M4A ', '3gp4', 'evil', '<svg', '\0\0\0\0']) {
      expect(sniffMediaType(ftyp(brand)), brand).toBeNull()
      expect(sniffMediaType(ftyp(brand, ['3gp5', 'wxyz'])), brand).toBeNull()
    }
  })

  it('accepts MP4 when a COMPATIBLE brand inside the ftyp box is allow-listed', () => {
    expect(sniffMediaType(ftyp('3gp4', ['isom']))).toBe('video/mp4')
    expect(sniffMediaType(ftyp('3gp4', ['3gp4', '3gp5', 'mp42']))).toBe('video/mp4')
    expect(sniffMediaType(ftyp('XAVC', ['mp42', 'iso2']))).toBe('video/mp4')
  })

  it('ignores brand-looking bytes that sit outside the ftyp box', () => {
    const outside = concat(ftyp('3gp4', ['3gp5']).slice(0, 20), ascii('isomisomisomisom'), new Uint8Array(16))
    expect(sniffMediaType(outside)).toBeNull()
    const lyingSize = ftyp('3gp4', ['isom'])
    lyingSize[3] = 16 // box says it ends before the compatible brand
    expect(sniffMediaType(lyingSize)).toBeNull()
  })

  it('never treats QuickTime, audio-only or HEIF majors as MP4, whatever they list as compatible', () => {
    for (const major of ['qt  ', 'M4A ', 'M4B ', 'heic', 'heix', 'mif1']) {
      expect(sniffMediaType(ftyp(major, ['isom', 'mp42'])), major).toBeNull()
    }
    expect(isQuickTime(ftyp('qt  ', ['qt  ']))).toBe(true)
    expect(isQuickTime(ftyp('qt  ', ['isom']))).toBe(true)
    expect(isQuickTime(ftyp('isom', ['qt  ']))).toBe(false)
    expect(isQuickTime(ascii('qt  '))).toBe(false)
    expect(isQuickTime(new Uint8Array(0))).toBe(false)
  })

  it('recognises AVIF written with a mif1 major brand', () => {
    expect(sniffMediaType(ftyp('mif1', ['mif1', 'avif', 'miaf']))).toBe('image/avif')
    expect(sniffMediaType(ftyp('avis', ['isom']))).toBe('image/avif')
  })

  it('is case-sensitive: wrong-case signatures are not accepted', () => {
    expect(sniffMediaType(ftyp('ISOM'))).toBeNull()
    expect(sniffMediaType(ftyp('Mp42'))).toBeNull()
    expect(sniffMediaType(ftyp('m4v '))).toBeNull()
    expect(sniffMediaType(ftyp('isom', [], 'FTYP'))).toBeNull()
    expect(sniffMediaType(ftyp('3gp4', ['ISOM']))).toBeNull()
    expect(sniffMediaType(ascii('%pdf-1.4\n'))).toBeNull()
    expect(sniffMediaType(ascii('gif89a....'))).toBeNull()
    expect(sniffMediaType(ascii('riff\0\0\0\0webpVP8 '))).toBeNull()
    expect(sniffMediaType(ascii('RIFF\0\0\0\0webpVP8 '))).toBeNull()
    expect(sniffMediaType(ebml('WEBM'))).toBeNull()
  })

  it('returns null for RIFF containers that are not WebP', () => {
    expect(sniffMediaType(ascii('RIFF\0\0\0\0WAVEfmt '))).toBeNull()
    expect(sniffMediaType(ascii('RIFF\0\0\0\0AVI LIST'))).toBeNull()
  })

  it('returns null for EBML that is not WebM (e.g. Matroska)', () => {
    expect(sniffMediaType(ebml('matroska'))).toBeNull()
    expect(sniffMediaType(ebml('webm', [0x42, 0x83]))).toBeNull()
    expect(sniffMediaType(concat(Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3]), ascii('....webm....')))).toBeNull()
  })

  it('returns null for an ICO header (not an accepted upload type)', () => {
    expect(sniffMediaType(Uint8Array.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0]))).toBeNull()
  })
})

describe('sniffMediaType — typed by leading bytes only', () => {
  it('a PNG signature followed by markup is typed image/png (so it can only ever be stored and served as a PNG)', () => {
    expect(sniffMediaType(concat(PNG_SIGNATURE, SVG))).toBe('image/png')
    expect(extensionFor('image/png')).toBe('png')
  })
})

describe('extensionFor', () => {
  it('maps every sniffable type to a fixed, safe extension', () => {
    const expected: Record<SniffedMediaType, string> = {
      'image/jpeg': 'jpg',
      'image/png': 'png',
      'image/webp': 'webp',
      'image/gif': 'gif',
      'image/avif': 'avif',
      'image/tiff': 'tiff',
      'video/mp4': 'mp4',
      'video/webm': 'webm',
      'application/pdf': 'pdf',
    }
    for (const [type, ext] of Object.entries(expected)) {
      expect(extensionFor(type as SniffedMediaType)).toBe(ext)
      expect(ext).toMatch(/^[a-z0-9]+$/)
    }
  })
})

describe('mediaClassOf', () => {
  it('classifies declared and sniffed types', () => {
    expect(mediaClassOf('image/png')).toBe('image')
    expect(mediaClassOf('image/svg+xml')).toBe('image')
    expect(mediaClassOf('video/mp4')).toBe('video')
    expect(mediaClassOf('video/quicktime')).toBe('video')
    expect(mediaClassOf('application/pdf')).toBe('pdf')
  })

  it('returns null for anything else', () => {
    expect(mediaClassOf('')).toBeNull()
    expect(mediaClassOf('text/html')).toBeNull()
    expect(mediaClassOf('application/octet-stream')).toBeNull()
    expect(mediaClassOf('application/pdf; charset=x')).toBeNull()
  })
})

describe('looksLikeSvg', () => {
  const yes: Array<[string, Uint8Array]> = [
    ['bare <svg>', SVG],
    ['XML prolog', XML_SVG],
    ['prolog + comment + doctype', SVG_WITH_SCRIPT],
    ['UTF-8 BOM', concat(Uint8Array.from([0xef, 0xbb, 0xbf]), SVG)],
    ['leading whitespace', concat(ascii(' \r\n\t'), SVG)],
    ['several comments', concat(ascii('<!-- a --><!-- b -->\n'), SVG)],
    ['doctype with internal subset', concat(ascii('<!DOCTYPE svg [ <!ENTITY x "y"> ]>\n'), SVG)],
    ['<svg> with no attributes', ascii('<svg><rect/></svg>')],
    ['self-closing', ascii('<svg/>')],
  ]
  it.each(yes)('true for %s', (_label, bytes) => {
    expect(looksLikeSvg(bytes)).toBe(true)
    expect(sniffMediaType(bytes)).toBeNull()
  })

  const no: Array<[string, Uint8Array]> = [
    ['empty', new Uint8Array(0)],
    ['HTML document', HTML],
    ['HTML embedding an svg', ascii('<html><body><svg></svg></body></html>')],
    ['text before the svg', concat(ascii('hello '), SVG)],
    ['another root element', ascii('<?xml version="1.0"?><svgx/>')],
    ['uppercase root', ascii('<SVG></SVG>')],
    ['script first', ascii('<script>1</script><svg/>')],
    ['unterminated comment', ascii('<!-- <svg>')],
    ['PDF', PDF],
    ['MP4', MP4],
    ['svg root beyond the sniff window', concat(ascii('<!--' + 'x'.repeat(SNIFF_BYTES) + '-->'), SVG)],
  ]
  it.each(no)('false for %s', (_label, bytes) => {
    expect(looksLikeSvg(bytes)).toBe(false)
  })

  it('is false for real binary images', async () => {
    for (const bytes of [await realPng(), await realJpeg(), await realWebp(), await realGif()]) {
      expect(looksLikeSvg(bytes)).toBe(false)
    }
  })
})

describe('classifyUpload', () => {
  const IMAGES_AND_VIDEO = ['image/jpeg', 'image/png', 'video/mp4']

  it('accepts content that is recognised, allowed and of the declared class', async () => {
    expect(classifyUpload(await realPng(), 'image/png', IMAGES_AND_VIDEO)).toEqual({
      ok: true, type: 'image/png', kind: 'image',
    })
    expect(classifyUpload(await realJpeg(), 'image/png', IMAGES_AND_VIDEO)).toEqual({
      ok: true, type: 'image/jpeg', kind: 'image',
    })
    expect(classifyUpload(MP4, 'video/x-m4v', IMAGES_AND_VIDEO)).toEqual({
      ok: true, type: 'video/mp4', kind: 'video',
    })
    expect(classifyUpload(PDF, 'application/pdf', ['application/pdf'])).toEqual({
      ok: true, type: 'application/pdf', kind: 'pdf',
    })
  })

  it('rejects unrecognised content', () => {
    for (const bytes of [SVG, HTML, new Uint8Array(0)]) {
      expect(classifyUpload(bytes, 'image/png', IMAGES_AND_VIDEO)).toEqual({
        ok: false, reason: 'unrecognised', message: null,
      })
    }
  })

  it('rejects a recognised type the caller does not allow', async () => {
    expect(classifyUpload(PDF, 'application/pdf', IMAGES_AND_VIDEO)).toEqual({
      ok: false, reason: 'not-allowed', message: null,
    })
    expect(classifyUpload(await realWebp(), 'image/webp', IMAGES_AND_VIDEO)).toEqual({
      ok: false, reason: 'not-allowed', message: null,
    })
  })

  it('rejects content whose class contradicts the declared type', async () => {
    expect(classifyUpload(await realPng(), 'video/mp4', IMAGES_AND_VIDEO)).toEqual({
      ok: false, reason: 'class-mismatch', message: null,
    })
    expect(classifyUpload(MP4, 'image/png', IMAGES_AND_VIDEO)).toEqual({
      ok: false, reason: 'class-mismatch', message: null,
    })
    expect(classifyUpload(MP4, 'text/html', IMAGES_AND_VIDEO)).toEqual({
      ok: false, reason: 'class-mismatch', message: null,
    })
  })

  it('rejects QuickTime with a specific, user-facing message', () => {
    for (const declared of ['video/quicktime', 'video/mp4']) {
      expect(classifyUpload(MOV, declared, IMAGES_AND_VIDEO)).toEqual({
        ok: false, reason: 'quicktime', message: MOV_NOT_SUPPORTED_MESSAGE,
      })
    }
    expect(MOV_NOT_SUPPORTED_MESSAGE).toBe("MOV video isn't supported. Export it as MP4.")
  })
})

describe('looksLikeSvg — linear time on hostile input', () => {
  const enc = (text: string) => new TextEncoder().encode(text)
  // Fastest of a few runs: a busy machine only adds time, backtracking is slow every time.
  const timed = (bytes: Uint8Array) => {
    let result: boolean | undefined
    const ms = bestTimeMs(() => { result = looksLikeSvg(bytes) }, 50)
    return { result, ms }
  }

  const hostile: Array<[string, Uint8Array]> = [
    ['repeated DOCTYPEs then junk', enc('<!DOCTYPE abcdefgh>'.repeat(7) + 'x')],
    ['many repeated DOCTYPEs then junk', enc('<!DOCTYPE abcdefgh>'.repeat(200) + 'x')],
    ['500 empty comments then junk', enc('<!---->'.repeat(500) + 'x')],
    ['400 comments then junk', enc('<!-- a -->'.repeat(400) + 'x')],
    ['1 MB of "<"', enc('<'.repeat(1024 * 1024))],
    ['1 MB of whitespace', enc(' '.repeat(1024 * 1024))],
    ['unterminated comment full of dashes', enc('<!--' + '-'.repeat(100_000))],
    ['unterminated doctype subset', enc('<!DOCTYPE svg [' + '['.repeat(100_000))],
    ['unterminated prolog', enc('<?xml ' + '?'.repeat(100_000))],
    ['nested-looking comment openers', enc('<!--<!--'.repeat(50_000))],
  ]

  it.each(hostile)('%s → false in under 50 ms', (_label, bytes) => {
    looksLikeSvg(enc('<svg/>')) // warm up
    const { result, ms } = timed(bytes)
    expect(result).toBe(false)
    expect(ms).toBeLessThan(50)
  })

  it('still accepts the legitimate shapes', () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><rect/></svg>'
    for (const text of [
      svg,
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' + svg,
      '<!DOCTYPE svg [ <!ENTITY ns "http://www.w3.org/2000/svg"> ]>\n' + svg,
      '<!DOCTYPE svg [\n  <!ENTITY a "1">\n  <!ENTITY b "2">\n]>' + svg,
      '<!-- made-with: some-tool - v1.2 -- almost -->\n' + svg,
      '<!-- a --><!-- b -->\n<!DOCTYPE svg>\n<!-- c -->\n' + svg,
      '﻿' + svg,
      '﻿<?xml version="1.0"?>' + svg,
      ' \t\r\n' + svg,
      '<svg>',
      '<svg/>',
      '<svg\n width="1"/>',
      '<!---->'.repeat(100) + svg,
    ]) {
      expect(looksLikeSvg(enc(text)), text.slice(0, 60)).toBe(true)
    }
  })

  it('still rejects everything else', () => {
    for (const text of [
      '',
      '<html><body><svg/></body></html>',
      '<!DOCTYPE html><html></html>',
      '<!DOCTYPE html><svg/>'.replace('<svg/>', '<p>x</p><svg/>'),
      'plain text mentioning <svg>',
      '<svgx/>',
      '<svg-icon/>',
      '<SVG/>',
      '<svg',
      '<!-- <svg/>',
      '<?xml version="1.0"?><root><svg/></root>',
      '<!DOCTYPE svg><!DOCTYPE svg><svg/>',
      'x<svg/>',
    ]) {
      expect(looksLikeSvg(enc(text)), text.slice(0, 60)).toBe(false)
    }
  })
})
