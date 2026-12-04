import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import { NOTICE_IMAGE_FULL_PX, NOTICE_IMAGE_THUMB_PX, isPhotoType, reencodeImage, type ReencodedImage } from '@/lib/media/image'
import { sniffMediaType } from '@/lib/media/sniff'
import {
  HTML_PAYLOAD, animatedWebp, bigJpeg, includes, jpegSideways, jpegWithGps, plainJpeg, plainPng, pngBomb, pngWithExif,
  polyglotJpeg, svgBehindPngSignature, webpWithXmp, SVG_TEXT,
} from '../../helpers/notice-media-fixtures'

async function ok(source: Buffer, type: Parameters<typeof reencodeImage>[1]): Promise<ReencodedImage> {
  const result = await reencodeImage(source, type)
  if (!result.ok) throw new Error(`expected an image, got ${result.reason}`)
  return result.image
}

/** No metadata block of any kind survives in a stored file. */
async function expectClean(file: Buffer): Promise<void> {
  const meta = await sharp(file).metadata()
  expect(meta.format).toBe('webp')
  expect(meta.exif).toBeUndefined()
  expect(meta.xmp).toBeUndefined()
  expect(meta.icc).toBeUndefined()
  expect(meta.iptc).toBeUndefined()
  expect(meta.orientation).toBeUndefined()
  for (const secret of ['SECRET-OWNER-NAME', 'SECRET-XMP-AUTHOR', 'Leaky 3000', 'TestCam', 'Exif', 'GPS', 'xmpmeta']) {
    expect(includes(file, secret), `stored file still contains "${secret}"`).toBe(false)
  }
}

describe('reencodeImage — metadata never survives (F2)', () => {
  it('test_jpeg_gps_stripped: a JPEG with a GPS position comes out with no EXIF at all', async () => {
    const input = await jpegWithGps()
    expect((await sharp(input).metadata()).exif).toBeDefined() // the fixture really carries it
    expect(includes(input, 'SECRET-OWNER-NAME')).toBe(true)
    const image = await ok(input, 'image/jpeg')
    await expectClean(image.full)
    await expectClean(image.thumb)
  })

  it('test_png_exif_chunk_stripped', async () => {
    const input = await pngWithExif()
    expect((await sharp(input).metadata()).exif).toBeDefined()
    const image = await ok(input, 'image/png')
    await expectClean(image.full)
    await expectClean(image.thumb)
  })

  it('test_webp_xmp_stripped', async () => {
    const input = await webpWithXmp()
    expect((await sharp(input).metadata()).xmp).toBeDefined()
    const image = await ok(input, 'image/webp')
    await expectClean(image.full)
    await expectClean(image.thumb)
  })
})

describe('reencodeImage — size, orientation and frames', () => {
  it('stores a full copy within 2048 px and a thumbnail within 480 px, never enlarged', async () => {
    const big = await ok(await bigJpeg(), 'image/jpeg')
    expect([big.width, big.height]).toEqual([NOTICE_IMAGE_FULL_PX, 1024])
    const full = await sharp(big.full).metadata()
    expect([full.width, full.height]).toEqual([2048, 1024])
    const thumb = await sharp(big.thumb).metadata()
    expect([thumb.width, thumb.height]).toEqual([NOTICE_IMAGE_THUMB_PX, 240])

    const small = await ok(await plainPng(64, 48), 'image/png')
    expect([small.width, small.height]).toEqual([64, 48])
    expect((await sharp(small.thumb).metadata()).width).toBe(64)
  })

  it('test_orientation_applied: a sideways photo is stored upright, with no orientation tag left', async () => {
    const image = await ok(await jpegSideways(), 'image/jpeg')
    expect([image.width, image.height]).toEqual([40, 60])
    await expectClean(image.full)
  })

  it('test_animated_webp_first_frame: an animation is stored as its first frame only', async () => {
    const input = await animatedWebp()
    expect((await sharp(input).metadata()).pages).toBe(2)
    const image = await ok(input, 'image/webp')
    const meta = await sharp(image.full).metadata()
    expect(meta.pages ?? 1).toBe(1)
    expect([meta.width, meta.height]).toEqual([8, 8])
    const { data } = await sharp(image.full).raw().toBuffer({ resolveWithObject: true })
    expect(data[0]).toBeGreaterThan(200) // red: the first frame
    expect(data[2]).toBeLessThan(60)
  })
})

describe('reencodeImage — hostile files (F1, F4)', () => {
  it('test_polyglot_reencoded / test_html_polyglot_jpeg_reencoded: appended markup is gone from both copies', async () => {
    const input = await polyglotJpeg()
    expect(sniffMediaType(input)).toBe('image/jpeg')
    expect(includes(input, 'POLYGLOT-PAYLOAD')).toBe(true)
    const image = await ok(input, 'image/jpeg')
    for (const file of [image.full, image.thumb]) {
      expect(sniffMediaType(file)).toBe('image/webp')
      expect(includes(file, 'POLYGLOT-PAYLOAD')).toBe(false)
      expect(includes(file, '<script')).toBe(false)
      expect(includes(file, 'PK\x03\x04')).toBe(false)
    }
    expect(HTML_PAYLOAD).toContain('POLYGLOT-PAYLOAD')
  })

  it('test_sniff_metadata_mismatch: refused before any pixel work when the decoder disagrees with the sniffed type', async () => {
    expect(await reencodeImage(await plainJpeg(), 'image/png')).toEqual({ ok: false, reason: 'INVALID_FILE' })
    expect(await reencodeImage(await plainPng(), 'image/webp')).toEqual({ ok: false, reason: 'INVALID_FILE' })
  })

  it('test_svg_disguised_as_png_rejected: markup is never decoded as a photo', async () => {
    expect(await reencodeImage(Buffer.from(SVG_TEXT), 'image/png')).toEqual({ ok: false, reason: 'INVALID_FILE' })
    expect(await reencodeImage(svgBehindPngSignature(), 'image/png')).toEqual({ ok: false, reason: 'INVALID_FILE' })
  })

  it('test_png_bomb_rejected: more than 40 million pixels is refused', async () => {
    const bomb = await pngBomb()
    expect(bomb.length).toBeLessThan(1024 * 1024)
    expect(await reencodeImage(bomb, 'image/png')).toEqual({ ok: false, reason: 'TOO_LARGE_DIMENSIONS' })
  }, 30_000)

  it('a truncated file and random bytes are INVALID_FILE, and no decoder text is returned', async () => {
    const jpeg = await plainJpeg(400, 300)
    const results = [
      await reencodeImage(jpeg.subarray(0, 40), 'image/jpeg'),
      await reencodeImage(Buffer.from('not an image at all'), 'image/jpeg'),
      await reencodeImage(Buffer.alloc(0), 'image/png'),
    ]
    for (const result of results) expect(result).toEqual({ ok: false, reason: 'INVALID_FILE' })
  })

  it('only JPEG, PNG and WebP are photo types', () => {
    expect(['image/jpeg', 'image/png', 'image/webp'].every(isPhotoType)).toBe(true)
    for (const type of ['image/gif', 'image/avif', 'image/tiff', 'video/mp4', 'image/svg+xml', 'toString', '', null]) {
      expect(isPhotoType(type)).toBe(false)
    }
  })
})
