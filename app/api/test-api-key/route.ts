import { NextRequest, NextResponse } from 'next/server'

export async function POST(req: NextRequest) {
  try {
    const { provider, key } = await req.json()
    if (!provider || !key) {
      return NextResponse.json({ error: 'Missing provider or key' }, { status: 400 })
    }

    if (provider === 'anthropic') {
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': key,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: 'claude-haiku-4-5-20251001',
          max_tokens: 10,
          messages: [{ role: 'user', content: 'hi' }],
        }),
      })
      if (res.ok) return NextResponse.json({ ok: true })
      const data = await res.json().catch(() => ({}))
      return NextResponse.json({ error: data?.error?.message ?? `HTTP ${res.status}` }, { status: 400 })
    }

    if (provider === 'openai') {
      const res = await fetch('https://api.openai.com/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
      })
      if (res.ok) return NextResponse.json({ ok: true })
      const data = await res.json().catch(() => ({}))
      return NextResponse.json({ error: data?.error?.message ?? `HTTP ${res.status}` }, { status: 400 })
    }

    if (provider === 'openrouter') {
      const res = await fetch('https://openrouter.ai/api/v1/auth/key', {
        headers: { Authorization: `Bearer ${key}` },
      })
      if (res.ok) return NextResponse.json({ ok: true })
      const data = await res.json().catch(() => ({}))
      return NextResponse.json({ error: data?.error?.message ?? `HTTP ${res.status}` }, { status: 400 })
    }

    if (provider === 'gemini') {
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models?key=${key}`,
      )
      if (res.ok) return NextResponse.json({ ok: true })
      const data = await res.json().catch(() => ({}))
      return NextResponse.json({ error: data?.error?.message ?? `HTTP ${res.status}` }, { status: 400 })
    }

    if (provider === 'mistral') {
      const res = await fetch('https://api.mistral.ai/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
      })
      if (res.ok) return NextResponse.json({ ok: true })
      const data = await res.json().catch(() => ({}))
      return NextResponse.json({ error: data?.error?.message ?? `HTTP ${res.status}` }, { status: 400 })
    }

    if (provider === 'groq') {
      const res = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${key}` },
      })
      if (res.ok) return NextResponse.json({ ok: true })
      const data = await res.json().catch(() => ({}))
      return NextResponse.json({ error: data?.error?.message ?? `HTTP ${res.status}` }, { status: 400 })
    }

    // Unknown provider — just confirm it was saved
    return NextResponse.json({ ok: true, note: 'No test available for this provider' })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Test failed'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
