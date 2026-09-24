import { NextRequest, NextResponse } from 'next/server'
import {
  COOKIE_ACCESS,
  COOKIE_EXPIRES,
  COOKIE_REFRESH,
  refreshAccessToken,
} from '@/lib/canva/client'

export const runtime = 'nodejs'

// GET a single asset by ID to confirm it exists on Canva's side + return
// owner info so we can see which account/team it landed in. Helps diagnose
// "uploaded but I can't find it" issues.
export async function POST(req: NextRequest) {
  const clientId     = process.env.CANVA_CLIENT_ID
  const clientSecret = process.env.CANVA_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    return NextResponse.json({ error: 'Canva env vars missing' }, { status: 500 })
  }

  let access = req.cookies.get(COOKIE_ACCESS)?.value
  const refresh = req.cookies.get(COOKIE_REFRESH)?.value
  const expiresAt = Number(req.cookies.get(COOKIE_EXPIRES)?.value ?? 0)

  if (!access && !refresh) {
    return NextResponse.json({ error: 'not_authenticated' }, { status: 401 })
  }

  let refreshedTokens: { access_token: string; refresh_token: string; expires_in: number } | null = null
  if (!access || (expiresAt && Date.now() > expiresAt - 60_000)) {
    if (!refresh) return NextResponse.json({ error: 'not_authenticated' }, { status: 401 })
    try {
      refreshedTokens = await refreshAccessToken(refresh, clientId, clientSecret)
      access = refreshedTokens.access_token
    } catch {
      return NextResponse.json({ error: 'canva auth expired' }, { status: 401 })
    }
  }
  if (!access) return NextResponse.json({ error: 'not_authenticated' }, { status: 401 })

  let assetId: string | undefined
  try {
    ;({ assetId } = await req.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (!assetId) return NextResponse.json({ error: 'Missing assetId' }, { status: 400 })

  try {
    const res = await fetch(`https://api.canva.com/rest/v1/assets/${encodeURIComponent(assetId)}`, {
      headers: { Authorization: `Bearer ${access}` },
    })
    const text = await res.text()
    let json: unknown = {}
    try { json = JSON.parse(text) } catch {}
    if (!res.ok) {
      const msg = (json as { message?: string })?.message ?? `Canva get-asset HTTP ${res.status}`
      return NextResponse.json({ error: msg, status: res.status }, { status: res.status })
    }

    const out = NextResponse.json(json)
    if (refreshedTokens) {
      const baseOpts = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
        path: '/',
      }
      out.cookies.set(COOKIE_ACCESS,  refreshedTokens.access_token,  { ...baseOpts, maxAge: refreshedTokens.expires_in })
      out.cookies.set(COOKIE_REFRESH, refreshedTokens.refresh_token, { ...baseOpts, maxAge: 60 * 60 * 24 * 60 })
      out.cookies.set(COOKIE_EXPIRES, String(Date.now() + refreshedTokens.expires_in * 1000), { ...baseOpts, maxAge: 60 * 60 * 24 * 60 })
    }
    return out
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Canva verify failed'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
