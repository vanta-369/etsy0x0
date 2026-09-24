/**
 * Keyword injection — pure Node.js via `sharp` (no Python required).
 *
 * Injects SEO keywords into JPEG EXIF metadata:
 *   - ImageDescription  (IFD0 0x010E)  — universal, read by all tools
 *   - XPKeywords        (IFD0 0x9C9E)  — Windows / Etsy search
 *   - UserComment       (Exif 0x9286)  — extended comment field
 *
 * PNG images get a tEXt "Keywords" chunk injected manually.
 */

import { NextRequest, NextResponse } from 'next/server'
import sharp from 'sharp'

// ─── JPEG EXIF injection ────────────────────────────────────────────────────
// We write a minimal TIFF/EXIF block from scratch so we can include all three
// keyword fields without relying on external EXIF libraries.

function writeLe16(buf: Buffer, offset: number, v: number) { buf.writeUInt16LE(v, offset) }
function writeLe32(buf: Buffer, offset: number, v: number) { buf.writeUInt32LE(v, offset) }

/** Build a raw EXIF (TIFF) block with keyword fields. Returns APP1 bytes. */
function buildExifBlock(keywords: string): Buffer {
  const kwAscii    = Buffer.from(keywords + '\0', 'latin1')        // ImageDescription (ASCII + NUL)
  const kwUtf16    = Buffer.from(keywords, 'utf16le')               // XPKeywords (UTF-16LE, no NUL)
  const userComment = Buffer.concat([
    Buffer.from('ASCII\x00\x00\x00'),                               // 8-byte charset prefix
    Buffer.from(keywords, 'ascii'),
  ])

  // IFD0 has 3 entries: ImageDescription, XPKeywords, ExifIFD pointer
  // ExifIFD has 1 entry: UserComment
  // TIFF header = 8 bytes
  // IFD0 = 2 + 3*12 + 4 = 42 bytes  (starts at offset 8)
  // ExifIFD = 2 + 1*12 + 4 = 18 bytes
  // Data area follows

  const IFD0_OFFSET  = 8
  const IFD0_SIZE    = 2 + 3 * 12 + 4      // entry count + 3 entries + next-IFD
  const EXIF_OFFSET  = IFD0_OFFSET + IFD0_SIZE
  const EXIF_SIZE    = 2 + 1 * 12 + 4
  const DATA_OFFSET  = EXIF_OFFSET + EXIF_SIZE

  // Data layout in the data area:
  const kwAsciiOff  = DATA_OFFSET
  const kwUtf16Off  = kwAsciiOff  + kwAscii.byteLength
  const userComOff  = kwUtf16Off  + kwUtf16.byteLength
  const totalSize   = userComOff  + userComment.byteLength

  const tiff = Buffer.alloc(totalSize, 0)

  // TIFF header (little-endian)
  tiff.write('II', 0, 'ascii')        // byte order: little-endian
  writeLe16(tiff, 2, 0x002A)          // TIFF magic
  writeLe32(tiff, 4, IFD0_OFFSET)     // offset to IFD0

  // IFD0: 3 entries
  writeLe16(tiff, IFD0_OFFSET, 3)
  let e = IFD0_OFFSET + 2

  // ImageDescription (0x010E) — type ASCII (2), count = bytes inc NUL
  writeLe16(tiff, e, 0x010E); writeLe16(tiff, e+2, 2); writeLe32(tiff, e+4, kwAscii.byteLength)
  writeLe32(tiff, e+8, kwAsciiOff); e += 12

  // XPKeywords (0x9C9E) — type BYTE (1), count = UTF-16LE byte count
  writeLe16(tiff, e, 0x9C9E); writeLe16(tiff, e+2, 1); writeLe32(tiff, e+4, kwUtf16.byteLength)
  writeLe32(tiff, e+8, kwUtf16Off); e += 12

  // ExifIFD pointer (0x8769) — type LONG (4), count 1, value = EXIF_OFFSET
  writeLe16(tiff, e, 0x8769); writeLe16(tiff, e+2, 4); writeLe32(tiff, e+4, 1)
  writeLe32(tiff, e+8, EXIF_OFFSET); e += 12

  writeLe32(tiff, e, 0) // next IFD offset = 0

  // ExifIFD: 1 entry
  writeLe16(tiff, EXIF_OFFSET, 1)
  e = EXIF_OFFSET + 2

  // UserComment (0x9286) — type UNDEFINED (7)
  writeLe16(tiff, e, 0x9286); writeLe16(tiff, e+2, 7); writeLe32(tiff, e+4, userComment.byteLength)
  writeLe32(tiff, e+8, userComOff); e += 12
  writeLe32(tiff, e, 0) // next IFD offset = 0

  // Data area
  kwAscii.copy(tiff, kwAsciiOff)
  kwUtf16.copy(tiff, kwUtf16Off)
  userComment.copy(tiff, userComOff)

  // Wrap in APP1 segment: FF E1 + 2-byte length (includes length bytes) + "Exif\0\0"
  const prefix  = Buffer.from([0xFF, 0xE1])
  const exifHdr = Buffer.from('Exif\x00\x00', 'ascii')
  const length  = Buffer.alloc(2)
  length.writeUInt16BE(exifHdr.byteLength + tiff.byteLength + 2) // +2 for length field itself
  return Buffer.concat([prefix, length, exifHdr, tiff])
}

/** Strip existing APP1/EXIF segments then insert our new one right after SOI. */
function injectExifIntoJpeg(jpegBuf: Buffer, keywords: string): Buffer {
  if (jpegBuf[0] !== 0xFF || jpegBuf[1] !== 0xD8)
    throw new Error('Not a valid JPEG')

  const app1 = buildExifBlock(keywords)

  // Walk segments, drop existing APP1 EXIF segments
  const kept: Buffer[] = []
  let i = 2
  while (i < jpegBuf.length - 1) {
    if (jpegBuf[i] !== 0xFF) break
    const marker = jpegBuf[i + 1]
    if (marker === 0xD9) break // EOI
    if (marker === 0xDA) { // SOS — rest is image data, copy verbatim
      kept.push(jpegBuf.slice(i))
      break
    }
    const segLen = jpegBuf.readUInt16BE(i + 2)
    const segBuf = jpegBuf.slice(i, i + 2 + segLen)
    // Drop existing APP1 that starts with "Exif\0\0"
    const isExifApp1 = marker === 0xE1 && segBuf.slice(4, 10).toString('ascii') === 'Exif\x00\x00'
    if (!isExifApp1) kept.push(segBuf)
    i += 2 + segLen
  }

  return Buffer.concat([
    jpegBuf.slice(0, 2), // SOI
    app1,                // our EXIF APP1
    ...kept,
  ])
}

// ─── PNG tEXt chunk injection ───────────────────────────────────────────────
function injectKeywordsIntoPng(pngBuf: Buffer, keywords: string): Buffer {
  // Build tEXt chunk: "Keywords\0<value>"
  const keyword  = Buffer.from('Keywords', 'latin1')
  const nul      = Buffer.from([0x00])
  const value    = Buffer.from(keywords, 'latin1')
  const data     = Buffer.concat([keyword, nul, value])
  const type     = Buffer.from('tEXt', 'ascii')

  // CRC over type + data
  const crcInput = Buffer.concat([type, data])
  const crc      = crc32(crcInput)
  const crcBuf   = Buffer.alloc(4); crcBuf.writeUInt32BE(crc >>> 0)

  const lenBuf   = Buffer.alloc(4); lenBuf.writeUInt32BE(data.byteLength)
  const chunk    = Buffer.concat([lenBuf, type, data, crcBuf])

  // Insert before IEND chunk
  const iendIdx = findIEND(pngBuf)
  if (iendIdx < 0) return Buffer.concat([pngBuf, chunk])
  return Buffer.concat([pngBuf.slice(0, iendIdx), chunk, pngBuf.slice(iendIdx)])
}

function findIEND(buf: Buffer): number {
  // Walk PNG chunks to find IEND
  let i = 8 // skip PNG signature
  while (i + 12 <= buf.length) {
    const len  = buf.readUInt32BE(i)
    const type = buf.slice(i + 4, i + 8).toString('ascii')
    if (type === 'IEND') return i
    i += 12 + len
  }
  return -1
}

function crc32(buf: Buffer): number {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j++)
      crc = (crc & 1) ? (crc >>> 1) ^ 0xEDB88320 : crc >>> 1
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

// ─── API handler ────────────────────────────────────────────────────────────
export async function POST(req: NextRequest) {
  try {
    const body     = await req.json()
    const images: { name: string; dataUrl: string }[] = body.images   ?? []
    const keywords: string[]                           = body.keywords ?? []

    if (!images.length)  return NextResponse.json({ error: 'No images provided' },  { status: 400 })
    if (!keywords.length) return NextResponse.json({ error: 'No keywords provided' }, { status: 400 })

    const kwString = keywords.join(', ')
    const results: { name: string; dataUrl: string }[] = []
    const errors:  string[] = []

    for (const img of images) {
      try {
        const b64       = img.dataUrl.split(',')[1]
        if (!b64) continue
        const inputBuf  = Buffer.from(b64, 'base64')

        // Detect format via sharp metadata
        const meta      = await sharp(inputBuf).metadata()
        let outputBuf: Buffer

        if (meta.format === 'jpeg') {
          // Re-encode through sharp first (normalises the JPEG), then inject EXIF
          const normalised = await sharp(inputBuf).jpeg({ quality: 95 }).toBuffer()
          outputBuf = injectExifIntoJpeg(normalised, kwString)
        } else if (meta.format === 'png') {
          outputBuf = injectKeywordsIntoPng(inputBuf, kwString)
        } else {
          // Fallback: convert to JPEG then inject
          const asJpeg  = await sharp(inputBuf).jpeg({ quality: 95 }).toBuffer()
          outputBuf = injectExifIntoJpeg(asJpeg, kwString)
        }

        const mime = meta.format === 'png' ? 'image/png' : 'image/jpeg'
        results.push({ name: img.name, dataUrl: `data:${mime};base64,${outputBuf.toString('base64')}` })
      } catch (err) {
        errors.push(`${img.name}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }

    return NextResponse.json({ results, errors })
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'Injection failed' },
      { status: 500 },
    )
  }
}
