import { NextRequest, NextResponse } from 'next/server'
import {
  COOKIE_ACCESS,
  COOKIE_EXPIRES,
  COOKIE_REFRESH,
  refreshAccessToken,
  uploadAssetToCanva,
} from '@/lib/canva/client'

export const runtime = 'nodejs'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const clientId     = process.env.CANVA_CLIENT_ID
  const clientSecret = process.env.CANVA_CLIENT_SECRET
  if (!clientId || !clientSecret) {
    return NextResponse.json({ error: 'Canva env vars missing in .env.local' }, { status: 500 })
  }

  let access  = req.cookies.get(COOKIE_ACCESS)?.value
  const refresh = req.cookies.get(COOKIE_REFRESH)?.value
  const expiresAtRaw = req.cookies.get(COOKIE_EXPIRES)?.value
  const expiresAt = expiresAtRaw ? Number(expiresAtRaw) : 0

  if (!access && !refresh) {
    return NextResponse.json({ error: 'not_authenticated' }, { status: 401 })
  }

  // Refresh proactively if the access token is missing OR expires within 60s.
  let refreshedTokens: { access_token: string; refresh_token: string; expires_in: number } | null = null
  if (!access || (expiresAt && Date.now() > expiresAt - 60_000)) {
    if (!refresh) return NextResponse.json({ error: 'not_authenticated' }, { status: 401 })
    try {
      refreshedTokens = await refreshAccessToken(refresh, clientId, clientSecret)
      access = refreshedTokens.access_token
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'refresh failed'
      return NextResponse.json({ error: `canva auth expired: ${msg}` }, { status: 401 })
    }
  }
  if (!access) return NextResponse.json({ error: 'not_authenticated' }, { status: 401 })

  let image: string | undefined
  let name: string | undefined
  try {
    ;({ image, name } = await req.json())
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }
  if (!image) return NextResponse.json({ error: 'Missing image' }, { status: 400 })
  if (!name)  name = `etsycratch-upload-${Date.now()}`

  try {
    const buffer = Buffer.from(image, 'base64')
    const result = await uploadAssetToCanva(buffer, name, access)

    const res = NextResponse.json({
      assetId:      result.assetId,
      name:         result.name,
      thumbnailUrl: result.thumbnailUrl ?? null,
    })

    // If we just refreshed, persist the new tokens back to cookies.
    if (refreshedTokens) {
      const baseOpts = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
        path: '/',
      }
      res.cookies.set(COOKIE_ACCESS,  refreshedTokens.access_token,  { ...baseOpts, maxAge: refreshedTokens.expires_in })
      res.cookies.set(COOKIE_REFRESH, refreshedTokens.refresh_token, { ...baseOpts, maxAge: 60 * 60 * 24 * 60 })
      res.cookies.set(COOKIE_EXPIRES, String(Date.now() + refreshedTokens.expires_in * 1000), { ...baseOpts, maxAge: 60 * 60 * 24 * 60 })
    }
    return res
  } catch (err) {
    console.error('[canva/upload] failed:', err)
    const msg = err instanceof Error ? err.message : 'Canva upload failed'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
