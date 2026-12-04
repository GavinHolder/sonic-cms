import sharp from 'sharp'

// Byte fixtures for upload / sniff tests. Everything is generated in-test; no files on disk.

const ascii = (s: string) => Uint8Array.from(Buffer.from(s, 'latin1'))

export function concat(...parts: Uint8Array[]): Uint8Array {
  return Uint8Array.from(Buffer.concat(parts.map((p) => Buffer.from(p))))
}

const solid = () =>
  sharp({ create: { width: 4, height: 4, channels: 3, background: { r: 200, g: 30, b: 30 } } })

export const realPng = async () => Uint8Array.from(await solid().png().toBuffer())
export const realJpeg = async () => Uint8Array.from(await solid().jpeg().toBuffer())
export const realWebp = async () => Uint8Array.from(await solid().webp().toBuffer())
export const realGif = async () => Uint8Array.from(await solid().gif().toBuffer())

/**
 * An ISO-BMFF `ftyp` box with the given major brand and compatible brands (box size is
 * exact), followed by filler standing in for the rest of the file.
 */
export function ftyp(major: string, compatible: string[] = [], fourcc = 'ftyp'): Uint8Array {
  const size = 16 + compatible.length * 4
  return concat(
    Uint8Array.from([0, 0, (size >> 8) & 0xff, size & 0xff]),
    ascii(fourcc),
    ascii(major),
    Uint8Array.from([0, 0, 2, 0]),
    ascii(compatible.join('')),
    ascii('\0\0\0\x08free'),
    new Uint8Array(40)
  )
}

export const MP4 = ftyp('isom', ['isom', 'iso2', 'avc1', 'mp41'])
export const MOV = ftyp('qt  ', ['qt  '])

/** EBML header carrying the given DocType ("webm" or "matroska"). */
export function ebml(docType: string, docTypeId: [number, number] = [0x42, 0x82]): Uint8Array {
  return concat(
    Uint8Array.from([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81, 0x01, 0x42, 0xf7, 0x81, 0x01]),
    Uint8Array.from([...docTypeId, 0x80 | docType.length]),
    ascii(docType),
    new Uint8Array(40)
  )
}

export const WEBM = ebml('webm')

export const PDF = ascii('%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< >>\n%%EOF\n')

export const SVG = ascii(
  '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4"/></svg>'
)
export const XML_SVG = ascii('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"/>')
export const SVG_WITH_SCRIPT = ascii(
  '<?xml version="1.0"?>\n<!-- logo -->\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd">\n' +
    '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><script>alert(1)</script><rect width="8" height="8" fill="#c00"/></svg>'
)
export const HTML = ascii('<!DOCTYPE html><html><body><p>hello</p></body></html>')

export const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

export { ascii }
