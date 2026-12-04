import { describe, it, expect } from 'vitest'
import {
  sniffMediaType,
  extensionFor,
  mediaClassOf,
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
  MP4,
  PDF,
  PNG_SIGNATURE,
  SVG,
  WEBM,
  XML_SVG,
} from '../../helpers/media-fixtures'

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
    }
  })

  it('is case-sensitive: wrong-case signatures are not accepted', () => {
    expect(sniffMediaType(ftyp('ISOM'))).toBeNull()
    expect(sniffMediaType(ftyp('Mp42'))).toBeNull()
    expect(sniffMediaType(ftyp('m4v '))).toBeNull()
    expect(sniffMediaType(ftyp('isom', 'FTYP'))).toBeNull()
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
