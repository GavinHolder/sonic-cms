import sharp from 'sharp'

// Image fixtures for the network status photo tests. Everything is generated in-test.

const noise = (width: number, height: number) =>
  sharp({ create: { width, height, channels: 3, background: { r: 30, g: 120, b: 200 }, noise: { type: 'gaussian', mean: 128, sigma: 30 } } })

const flat = (width: number, height: number, background = { r: 200, g: 30, b: 30 }) =>
  sharp({ create: { width, height, channels: 3, background } })

export const GPS_EXIF = {
  IFD0: { Make: 'TestCam', Model: 'Leaky 3000', Copyright: 'SECRET-OWNER-NAME' },
  IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '26/1 12/1 16/1', GPSLongitudeRef: 'E', GPSLongitude: '28/1 2/1 44/1' },
}

/** A photo as a phone writes it: EXIF with the camera, an owner name and a GPS position. */
export const jpegWithGps = (width = 64, height = 48) => flat(width, height).jpeg().withExif(GPS_EXIF).toBuffer()
/** Stored sideways (3:2 wide pixels), meant to be shown upright through EXIF orientation 6. */
export const jpegSideways = () => flat(60, 40).jpeg().withMetadata({ orientation: 6 }).toBuffer()
export const pngWithExif = () => flat(40, 30).png().withExif(GPS_EXIF).toBuffer()
export const webpWithXmp = () =>
  flat(40, 30).webp().withXmp('<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:creator="SECRET-XMP-AUTHOR"/></rdf:RDF></x:xmpmeta>').toBuffer()
export const plainJpeg = (width = 64, height = 48) => flat(width, height).jpeg().toBuffer()
export const plainPng = (width = 64, height = 48) => flat(width, height).png().toBuffer()
export const plainWebp = (width = 64, height = 48) => flat(width, height).webp().toBuffer()
/** A photo that does not compress to nothing, to reach real file sizes. */
export const noisyJpeg = (width: number, height: number) => noise(width, height).jpeg({ quality: 95 }).toBuffer()
/** Wider and taller than the stored full size. */
export const bigJpeg = () => flat(3000, 1500).jpeg().toBuffer()
/** A few kilobytes that decode to 49 million pixels. */
export const pngBomb = () => flat(7000, 7000, { r: 0, g: 0, b: 0 }).png({ compressionLevel: 9 }).toBuffer()

/** Two frames of different colours, 8x8 each. */
export async function animatedWebp(): Promise<Buffer> {
  const frame = (background: { r: number; g: number; b: number }) => flat(8, 8, background).png().toBuffer()
  const frames = await Promise.all([frame({ r: 255, g: 0, b: 0 }), frame({ r: 0, g: 0, b: 255 })])
  return sharp(frames, { join: { animated: true } }).webp({ delay: [100, 100], loop: 0 }).toBuffer()
}

export const HTML_PAYLOAD = '<html><script>alert("POLYGLOT-PAYLOAD")</script></html>'
/** A real JPEG with markup (and a ZIP signature) glued on the end. */
export async function polyglotJpeg(): Promise<Buffer> {
  return Buffer.concat([await plainJpeg(), Buffer.from('PK\x03\x04', 'latin1'), Buffer.from(HTML_PAYLOAD, 'latin1')])
}

export const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>alert(1)</script><rect width="8" height="8"/></svg>'
export const HTML_TEXT = '<!DOCTYPE html><html><body><script>alert(1)</script></body></html>'
/** Markup behind a real PNG signature: sniffs as PNG, is not one. */
export const svgBehindPngSignature = () => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(SVG_TEXT, 'latin1')])

export const includes = (haystack: Buffer, needle: string): boolean => haystack.includes(Buffer.from(needle, 'latin1'))
