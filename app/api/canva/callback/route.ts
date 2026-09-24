import { NextRequest, NextResponse } from 'next/server'
import {
  COOKIE_ACCESS,
  COOKIE_EXPIRES,
  COOKIE_REFRESH,
  COOKIE_STATE,
  COOKIE_VERIFIER,
  exchangeCodeForToken,
} from '@/lib/canva/client'

export const runtime = 'nodejs'

// Tiny HTML page that closes the popup and notifies the opener window via
// postMessage. The main app listens for this and retries the pending upload
// without ever leaving (or reloading) the Results page.
function closePopupHtml(status: 'ok' | 'error', message?: string) {
  // Escape any quotes in the message so we don't break the inline JSON.
  const safeMsg = JSON.stringify(message ?? '')
  return `<!doctype html><html><head><meta charset="utf-8"><title>Canva auth</title>
<style>body{font:14px system-ui;background:#0f0f0f;color:#ddd;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}</style>
</head><body>
<div>${status === 'ok' ? 'Authorized — closing…' : `Error: ${message ?? 'auth failed'}`}</div>
<script>
  try {
    if (window.opener) {
      window.opener.postMessage({ source: 'canva_auth', status: ${JSON.stringify(status)}, message: ${safeMsg} }, window.location.origin);
    }
  } catch (e) {}
  setTimeout(() => { try { window.close() } catch (e) {} }, 300);
</script>
</body></html>`
}

function htmlResponse(html: string, setCookies?: (res: NextResponse) => void) {
  const res = new NextResponse(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  setCookies?.(res)
  return res
}

export async function GET(req: NextRequest) {
  const clientId     = process.env.CANVA_CLIENT_ID
  const clientSecret = process.env.CANVA_CLIENT_SECRET
  const redirectUri  = process.env.CANVA_REDIRECT_URI
  if (!clientId || !clientSecret || !redirectUri) {
    return htmlResponse(closePopupHtml('error', 'Canva env vars missing'))
  }

  const code   = req.nextUrl.searchParams.get('code')
  const state  = req.nextUrl.searchParams.get('state')
  const error  = req.nextUrl.searchParams.get('error')
  if (error)  return htmlResponse(closePopupHtml('error', `Canva returned: ${error}`))
  if (!code)  return htmlResponse(closePopupHtml('error', 'Missing authorization code'))

  const expectedState = req.cookies.get(COOKIE_STATE)?.value
  const verifier      = req.cookies.get(COOKIE_VERIFIER)?.value

  if (!expectedState || !verifier) {
    return htmlResponse(closePopupHtml('error', 'OAuth session expired'))
  }
  if (state !== expectedState) {
    return htmlResponse(closePopupHtml('error', 'OAuth state mismatch (possible CSRF)'))
  }

  try {
    const token = await exchangeCodeForToken(code, verifier, clientId, clientSecret, redirectUri)
    const expiresAt = Date.now() + token.expires_in * 1000

    return htmlResponse(closePopupHtml('ok'), (res) => {
      const baseOpts = {
        httpOnly: true,
        secure: process.env.NODE_ENV === 'production',
        sameSite: 'lax' as const,
        path: '/',
      }
      res.cookies.set(COOKIE_ACCESS,  token.access_token,  { ...baseOpts, maxAge: token.expires_in })
      res.cookies.set(COOKIE_REFRESH, token.refresh_token, { ...baseOpts, maxAge: 60 * 60 * 24 * 60 })
      res.cookies.set(COOKIE_EXPIRES, String(expiresAt),    { ...baseOpts, maxAge: 60 * 60 * 24 * 60 })
      res.cookies.delete(COOKIE_VERIFIER)
      res.cookies.delete(COOKIE_STATE)
      res.cookies.delete('canva_return_to')
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Canva token exchange failed'
    return htmlResponse(closePopupHtml('error', msg))
  }
}
