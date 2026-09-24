import { NextRequest, NextResponse }  from 'next/server'
import { generateListing }            from '@/lib/gemini/listing-service'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  try {
    const { title, prompt, image } = await req.json()

    const listing = await generateListing({
      title,
      prompt,
      imageBase64: image ?? undefined,
    })

    return NextResponse.json({ listing })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Failed'
    // 400 for misconfigured env / missing key, 502 for upstream Gemini errors.
    const status  = message.includes('GEMINI_API_KEY') ? 400 : 502
    return NextResponse.json({ error: message }, { status })
  }
}
