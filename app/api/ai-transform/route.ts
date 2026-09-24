import { NextRequest, NextResponse } from 'next/server'
import { runKieModel, getModel, uploadBase64ToKie } from '@/lib/kie/client'

export const runtime = 'nodejs'
export const maxDuration = 300

const KIE_KEY = process.env.KIE_API_KEY

export async function POST(req: NextRequest) {
  if (!KIE_KEY) {
    return NextResponse.json({ error: 'KIE_API_KEY not set in .env.local' }, { status: 500 })
  }

  let image: string | undefined
  let prompt: string | undefined
  let model: string | undefined
  let aspectRatio: string | undefined
  let resolution: string | undefined

  try {
    ;({ image, prompt, model, aspectRatio, resolution } = await req.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  if (!model) return NextResponse.json({ error: 'Missing model' }, { status: 400 })
  const entry = getModel(model)
  if (!entry) return NextResponse.json({ error: `Unknown model: ${model}` }, { status: 400 })

  const trimmedPrompt = (prompt ?? '').trim()
  if (!trimmedPrompt) return NextResponse.json({ error: 'Missing prompt' }, { status: 400 })

  try {
    // Image-to-image models need a public URL for the source image. Upload it
    // to kie.ai's own file host (auto-deletes after 3 days). Text-to-image
    // models skip the upload entirely.
    let imageUrl = ''
    if (entry.supportsImage) {
      if (!image) return NextResponse.json({ error: 'Missing image for image-to-image model' }, { status: 400 })
      imageUrl = await uploadBase64ToKie(image, KIE_KEY, 'transform-inputs')
    }

    // Run the model on kie.ai (creates task + polls).
    const resultUrl = await runKieModel(
      model,
      {
        prompt: trimmedPrompt,
        imageUrl,
        aspectRatio: (aspectRatio as 'auto' | '1:1' | '4:3' | '3:4' | '16:9' | '9:16' | '3:2' | '2:3' | '21:9' | undefined) ?? 'auto',
        resolution: (resolution as '1K' | '2K' | '4K' | undefined),
      },
      KIE_KEY,
    )

    // Fetch the generated image and return it as base64 to the client.
    const imgRes = await fetch(resultUrl)
    if (!imgRes.ok) throw new Error(`Failed to download result: ${imgRes.status}`)
    const arrBuf = await imgRes.arrayBuffer()
    const mimeType = imgRes.headers.get('content-type') ?? 'image/png'
    const base64 = Buffer.from(arrBuf).toString('base64')

    return NextResponse.json({ imageData: base64, mimeType, resultUrl })
  } catch (err) {
    console.error('[ai-transform] failed:', err)
    let msg = 'Transform failed'
    if (err instanceof Error) {
      msg = err.message
    } else if (err && typeof err === 'object') {
      const e = err as { message?: string; error?: { message?: string } }
      msg = e.message ?? e.error?.message ?? JSON.stringify(err)
    }
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
