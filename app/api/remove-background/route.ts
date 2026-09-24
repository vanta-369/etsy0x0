import { NextRequest, NextResponse } from 'next/server'
import { removeBackgroundKie } from '@/lib/kie/client'

export const runtime = 'nodejs'
export const maxDuration = 300

const KIE_KEY = process.env.KIE_API_KEY

export async function POST(req: NextRequest) {
  if (!KIE_KEY) {
    return NextResponse.json({ error: 'KIE_API_KEY not set in .env.local' }, { status: 500 })
  }

  let image: string | undefined
  try {
    ;({ image } = await req.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (!image) return NextResponse.json({ error: 'Missing image' }, { status: 400 })

  try {
    const resultUrl = await removeBackgroundKie(image, KIE_KEY)
    const imgRes = await fetch(resultUrl)
    if (!imgRes.ok) throw new Error(`Failed to download result: ${imgRes.status}`)
    const arrBuf = await imgRes.arrayBuffer()
    const mimeType = imgRes.headers.get('content-type') ?? 'image/png'
    const base64 = Buffer.from(arrBuf).toString('base64')
    return NextResponse.json({ imageData: base64, mimeType, resultUrl })
  } catch (err) {
    console.error('[remove-background] failed:', err)
    let msg = 'Remove background failed'
    if (err instanceof Error) msg = err.message
    else if (err && typeof err === 'object') {
      msg = (err as { message?: string }).message ?? JSON.stringify(err)
    }
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
