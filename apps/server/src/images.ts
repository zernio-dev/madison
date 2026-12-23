import { invalid } from './types.ts'

export const MAX_IMAGE_BYTES = 4 * 1024 * 1024
/** Longest base64 string that can decode to MAX_IMAGE_BYTES. */
export const MAX_IMAGE_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4

export type DecodedImage = { mediaType: string; data: string; bytes: number }

/** Detects PNG, JPEG, GIF or WebP from magic bytes. */
export function sniffMediaType(b: Uint8Array): string | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png'
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg'
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif'
  if (
    b.length >= 12 &&
    b[0] === 0x52 &&
    b[1] === 0x49 &&
    b[2] === 0x46 &&
    b[3] === 0x46 &&
    b[8] === 0x57 &&
    b[9] === 0x45 &&
    b[10] === 0x42 &&
    b[11] === 0x50
  ) {
    return 'image/webp'
  }
  return null
}

/** Validates one inline base64 image (4 MB cap, PNG/JPEG/GIF/WebP by content) and normalises it for the API. */
export function decodeImage(data: string): DecodedImage {
  if (data.length > MAX_IMAGE_BASE64_CHARS) throw invalid('image is larger than 4 MB')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(data) || data.length % 4 !== 0) throw invalid('image data is not valid base64')
  const buf = Buffer.from(data, 'base64')
  if (buf.byteLength > MAX_IMAGE_BYTES) throw invalid('image is larger than 4 MB')
  // Trust the bytes, not the declared type: the API rejects a mismatched media type.
  const mediaType = sniffMediaType(buf)
  if (!mediaType) throw invalid('image is not a PNG, JPEG, GIF or WebP')
  return { mediaType, data, bytes: buf.byteLength }
}
