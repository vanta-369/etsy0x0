// lib/jobs/__tests__/design-generation.test.ts
import { describe, it, expect } from 'vitest'
import sharp from 'sharp'
import {
  computePaddedSize,
  buildSharpPipeline,
  type ProcessOptions,
} from '@/lib/jobs/design-generation'

describe('computePaddedSize', () => {
  it('returns target size when padding is 0', () => {
    const { inner } = computePaddedSize(1024, 0)
    expect(inner).toBe(1024)
  })

  it('reduces inner size by padding percentage on each side', () => {
    // 10% padding on each side → inner = 1024 * (1 - 0.10 * 2) = 1024 * 0.80 = 819
    const { inner } = computePaddedSize(1024, 10)
    expect(inner).toBe(Math.round(1024 * 0.8))
  })

  it('clamps inner size to at least 1px', () => {
    const { inner } = computePaddedSize(512, 50)
    expect(inner).toBeGreaterThanOrEqual(1)
  })

  it('returns target for all valid sizes', () => {
    for (const size of [512, 1024, 2048] as const) {
      const { target } = computePaddedSize(size, 5)
      expect(target).toBe(size)
    }
  })
})

describe('buildSharpPipeline', () => {
  it('returns a buffer when called with toBuffer()', async () => {
    const inputBuffer = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const opts: ProcessOptions = {
      targetSize: 512,
      background: 'transparent',
      padding: 0,
    }

    const result = await buildSharpPipeline(inputBuffer, opts).toBuffer()
    expect(result).toBeInstanceOf(Buffer)
    expect(result.length).toBeGreaterThan(0)
  })

  it('produces a PNG of exact target dimensions', async () => {
    const inputBuffer = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 128, g: 64, b: 32 } },
    })
      .png()
      .toBuffer()

    const opts: ProcessOptions = { targetSize: 512, background: 'white', padding: 0 }
    const outputBuffer = await buildSharpPipeline(inputBuffer, opts).toBuffer()
    const meta = await sharp(outputBuffer).metadata()

    expect(meta.width).toBe(512)
    expect(meta.height).toBe(512)
    expect(meta.format).toBe('png')
  })

  it('applies padding so output is still target size', async () => {
    const inputBuffer = await sharp({
      create: { width: 100, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const opts: ProcessOptions = { targetSize: 1024, background: 'white', padding: 10 }
    const outputBuffer = await buildSharpPipeline(inputBuffer, opts).toBuffer()
    const meta = await sharp(outputBuffer).metadata()

    expect(meta.width).toBe(1024)
    expect(meta.height).toBe(1024)
  })
})
