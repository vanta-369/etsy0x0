/**
 * GET /api/etsy/connect
 *
 * Initiates Etsy OAuth 2.0 + PKCE flow.
 * Generates code_verifier + code_challenge, stores them in an HTTP-only
 * cookie, then redirects the user to the Etsy authorization page.
 */

import { NextRequest, NextResponse } from 'next/server'
import { cookies }                   from 'next/headers'
import { createHash, randomBytes }   from 'crypto'
import { getAuthUser }               from '@/lib/auth/get-user'

function base64url(buf: Buffer): string {
  return buf.toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

export async function GET(_req: NextRequest) {
  // Must be logged in to initiate OAuth
  try {
    await getAuthUser()
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const clientId = process.env.ETSY_CLIENT_ID
  if (!clientId) {
    return NextResponse.json(
      { error: 'ETSY_CLIENT_ID is not configured on the server.' },
      { status: 500 },
    )
  }

  const appUrl     = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  const redirectUri = process.env.ETSY_REDIRECT_URI ?? `${appUrl}/api/etsy/callback`

  // ── PKCE ─────────────────────────────────────────────────────────────────
  // code_verifier: 32 random bytes → base64url ≈ 43 chars (within 43–128 spec)
  const codeVerifier  = base64url(randomBytes(32))
  const codeChallenge = base64url(createHash('sha256').update(codeVerifier).digest())
  const state         = base64url(randomBytes(16))

  // ── Store verifier + state in a short-lived HTTP-only cookie ─────────────
  const cookieStore = await cookies()
  cookieStore.set('etsy_oauth', JSON.stringify({ codeVerifier, state }), {
    httpOnly: true,
    secure:   process.env.NODE_ENV === 'production',
    sameSite: 'lax',
    maxAge:   600, // 10 minutes
    path:     '/',
  })

  // ── Build Etsy authorization URL ─────────────────────────────────────────
  const params = new URLSearchParams({
    response_type:         'code',
    redirect_uri:          redirectUri,
    scope:                 'listings_r listings_w listings_d shops_r transactions_r',
    client_id:             clientId,
    state,
    code_challenge:        codeChallenge,
    code_challenge_method: 'S256',
  })

  return NextResponse.redirect(
    `https://www.etsy.com/oauth/connect?${params.toString()}`,
  )
}
