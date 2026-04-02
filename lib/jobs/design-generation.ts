// lib/jobs/design-generation.ts
import sharp from 'sharp'
import { fetchSafe } from '@/lib/ssrf/check-url'
import { uploadBuffer } from '@/lib/cloudinary/upload'
import type { CloudinaryUploadResult } from '@/lib/cloudinary/upload'

export interface ProcessOptions {
  targetSize: 512 | 1024 | 2048
  background: 'transparent' | 'white'
  padding: number // 0–20 (percentage of target size per side)
}

export interface PaddedSize {
  target: number
  inner: number
}

/**
 * Compute the pixel dimensions after applying symmetric padding.
 * padding=10 means 10% of target on each side, so content area = target * (1 - 0.20).
 */
export function computePaddedSize(targetSize: number, paddingPct: number): PaddedSize {
  const inner = Math.max(1, Math.round(targetSize * (1 - (paddingPct / 100) * 2)))
  return { target: targetSize, inner }
}

/**
 * Build the Sharp pipeline that:
 *  1. Resizes inputBuffer to fit within inner x inner (contain)
 *  2. Extends canvas to target x target with the requested background
 *  3. Outputs PNG
 */
export function buildSharpPipeline(
  inputBuffer: Buffer,
  opts: ProcessOptions
): sharp.Sharp {
  const { target, inner } = computePaddedSize(opts.targetSize, opts.padding)

  const bgColor =
    opts.background === 'white'
      ? { r: 255, g: 255, b: 255, alpha: 1 }
      : { r: 0, g: 0, b: 0, alpha: 0 }

  return sharp(inputBuffer)
    .resize(inner, inner, {
      fit: 'contain',
      background: bgColor,
      withoutEnlargement: false,
    })
    .extend({
      top: Math.floor((target - inner) / 2),
      bottom: Math.ceil((target - inner) / 2),
      left: Math.floor((target - inner) / 2),
      right: Math.ceil((target - inner) / 2),
      background: bgColor,
    })
    .png()
}

export interface ProcessDesignResult {
  outputUrl: string
  width: number
  height: number
}

/**
 * Full pipeline for one design:
 *  1. Fetch design PNG from Cloudinary URL (SSRF-safe)
 *  2. Run Sharp processing
 *  3. Upload result to Cloudinary
 *  4. Return upload metadata
 */
export async function processDesign(
  sourceUrl: string,
  opts: ProcessOptions,
  cloudinaryFolder: string,
  publicId?: string
): Promise<ProcessDesignResult> {
  const arrayBuffer = await fetchSafe(sourceUrl, 20 * 1024 * 1024)
  const inputBuffer = Buffer.from(arrayBuffer)
  const outputBuffer = await buildSharpPipeline(inputBuffer, opts).toBuffer()
  const result: CloudinaryUploadResult = await uploadBuffer(
    outputBuffer,
    cloudinaryFolder,
    publicId
  )
  return {
    outputUrl: result.secure_url,
    width: result.width,
    height: result.height,
  }
}
