import { NextRequest, NextResponse } from 'next/server'
import {
  CANVA_AUTH_URL,
  CANVA_SCOPES,
  COOKIE_STATE,
  COOKIE_VERIFIER,
  generatePkce,
  generateState,
} from '@/lib/canva/client'

export const runtime = 'nodejs'

export async function GET(req: NextRequest) {
  const clientId    = process.env.CANVA_CLIENT_ID
  const redirectUri = process.env.CANVA_REDIRECT_URI
  if (!clientId || !redirectUri) {
    return NextResponse.json({ error: 'CANVA_CLIENT_ID or CANVA_REDIRECT_URI not set in .env.local' }, { status: 500 })
  }

  const { verifier, challenge } = generatePkce()
  const state = generateState()

  // Where to bounce the user back to in the app after Canva redirects to our callback.
  // Falls back to the Results page since that's the main return target.
  const returnTo = req.nextUrl.searchParams.get('return_to') ?? '/projects?step=results'

  const params = new URLSearchParams({
    code_challenge: challenge,
    // Canva docs example uses lowercase `s256` — uppercase `S256` (per OAuth
    // RFC 7636) is accepted by some providers but Canva specifically asks for
    // lowercase. Keep this in sync with their docs.
    code_challenge_method: 's256',
    scope: CANVA_SCOPES.join(' '),
    response_type: 'code',
    client_id: clientId,
    state,
    redirect_uri: redirectUri,
  })

  const res = NextResponse.redirect(`${CANVA_AUTH_URL}?${params.toString()}`)

  const cookieOpts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
    maxAge: 60 * 10, // 10 minutes — auth flow should complete within this window
  }
  res.cookies.set(COOKIE_VERIFIER, verifier, cookieOpts)
  res.cookies.set(COOKIE_STATE, state, cookieOpts)
  // Persist the return URL for the callback to read.
  res.cookies.set('canva_return_to', returnTo, cookieOpts)
  return res
}
