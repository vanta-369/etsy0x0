/**
 * GET /api/etsy/callback
 *
 * OAuth 2.0 callback handler:
 *   1. Validates state param against HTTP-only cookie
 *   2. Exchanges authorization code + code_verifier for access/refresh tokens
 *      (application/x-www-form-urlencoded as specified by Etsy auth docs)
 *   3. Extracts Etsy user_id from the token prefix  (format: "USER_ID.TOKEN")
 *   4. Fetches shop info (best-effort)
 *   5. Upserts the connection into `etsy_connections` via service-role client
 *   6. Redirects to /settings?etsy=connected  (or ?etsy=error on failure)
 */

import { NextRequest, NextResponse } from 'next/server'
import { cookies }                   from 'next/headers'
import { getAuthUser }               from '@/lib/auth/get-user'
import { createServiceClient }       from '@/lib/supabase/server'

const ETSY_TOKEN_URL = 'https://api.etsy.com/v3/public/oauth/token'
const ETSY_BASE      = 'https://openapi.etsy.com/v3'

function redirect(appUrl: string, query: string) {
  return NextResponse.redirect(`${appUrl}/settings?${query}`)
}

/** x-api-key header value: "clientId:secret" when secret is set, else just "clientId" */
function etsyApiKey(): string {
  const id     = process.env.ETSY_CLIENT_ID     ?? ''
  const secret = process.env.ETSY_CLIENT_SECRET ?? ''
  return secret ? `${id}:${secret}` : id
}

export async function GET(req: NextRequest) {
  const appUrl   = process.env.NEXT_PUBLIC_APP_URL ?? 'http://localhost:3000'
  const url      = new URL(req.url)
  const code     = url.searchParams.get('code')
  const state    = url.searchParams.get('state')
  const errParam = url.searchParams.get('error')

  // ── User cancelled or Etsy returned an error ──────────────────────────────
  if (errParam) {
    return redirect(appUrl, `etsy=error&reason=${encodeURIComponent(errParam)}`)
  }
  if (!code || !state) {
    return redirect(appUrl, 'etsy=error&reason=missing_params')
  }

  // ── Read + delete OAuth cookie ────────────────────────────────────────────
  const cookieStore = await cookies()
  const raw         = cookieStore.get('etsy_oauth')?.value
  cookieStore.delete('etsy_oauth')

  if (!raw) {
    return redirect(appUrl, 'etsy=error&reason=session_expired')
  }

  let codeVerifier: string, savedState: string
  try {
    const parsed = JSON.parse(raw)
    codeVerifier = parsed.codeVerifier
    savedState   = parsed.state
  } catch {
    return redirect(appUrl, 'etsy=error&reason=invalid_session')
  }

  if (state !== savedState) {
    return redirect(appUrl, 'etsy=error&reason=state_mismatch')
  }

  // ── Authenticate Supabase user ────────────────────────────────────────────
  let userId: string
  try {
    const user = await getAuthUser()
    userId = user.id
  } catch {
    return NextResponse.redirect(`${appUrl}/login`)
  }

  const clientId    = process.env.ETSY_CLIENT_ID!
  const redirectUri = process.env.ETSY_REDIRECT_URI ?? `${appUrl}/api/etsy/callback`

  // ── Exchange code for tokens (form-encoded per Etsy auth docs) ───────────
  const tokenRes = await fetch(ETSY_TOKEN_URL, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    new URLSearchParams({
      grant_type:    'authorization_code',
      client_id:     clientId,
      redirect_uri:  redirectUri,
      code,
      code_verifier: codeVerifier,
    }),
  })

  if (!tokenRes.ok) {
    const errText = await tokenRes.text().catch(() => tokenRes.status.toString())
    console.error('[etsy/callback] token exchange failed:', errText)
    return redirect(appUrl, `etsy=error&reason=token_exchange&detail=${encodeURIComponent(errText)}`)
  }

  const tokenData = await tokenRes.json()
  const { access_token, refresh_token, expires_in } = tokenData

  if (!access_token || !refresh_token) {
    console.error('[etsy/callback] missing tokens in response:', tokenData)
    return redirect(appUrl, 'etsy=error&reason=missing_tokens')
  }

  // ── Extract user_id from token prefix ("USER_ID.TOKEN_STRING") ───────────
  // Documented: "An Etsy access token includes your shop/user ID as a token prefix"
  const etsyUserId = String(access_token).split('.')[0]

  if (!etsyUserId || !/^\d+$/.test(etsyUserId)) {
    console.error('[etsy/callback] could not extract user_id from token:', access_token.slice(0, 20))
    return redirect(appUrl, 'etsy=error&reason=invalid_token_format')
  }

  // ── Fetch shop info (best-effort) ─────────────────────────────────────────
  let shopId:   string | null = null
  let shopName: string | null = null

  try {
    const shopsRes = await fetch(
      `${ETSY_BASE}/application/users/${etsyUserId}/shops`,
      {
        headers: {
          'Authorization': `Bearer ${access_token}`,
          'x-api-key':     etsyApiKey(),
        },
      },
    )
    if (shopsRes.ok) {
      const shopsData = await shopsRes.json()
      // API returns either { results: [...] } or a single shop object
      const shop = Array.isArray(shopsData?.results)
        ? shopsData.results[0]
        : (shopsData?.shop_id ? shopsData : null)
      if (shop?.shop_id) {
        shopId   = String(shop.shop_id)
        shopName = shop.shop_name ?? null
      }
    } else {
      console.warn('[etsy/callback] shop fetch failed:', shopsRes.status, await shopsRes.text().catch(() => ''))
    }
  } catch (e) {
    console.warn('[etsy/callback] shop fetch error (non-fatal):', e)
  }

  // ── Upsert connection into DB ─────────────────────────────────────────────
  const supabase  = createServiceClient()
  const expiresAt = typeof expires_in === 'number'
    ? new Date(Date.now() + expires_in * 1000).toISOString()
    : null

  const { error: dbErr } = await supabase
    .from('etsy_connections')
    .upsert(
      {
        user_id:          userId,
        access_token,
        refresh_token,
        etsy_user_id:     etsyUserId,
        shop_id:          shopId,
        shop_name:        shopName,
        token_expires_at: expiresAt,
      },
      { onConflict: 'user_id' },
    )

  if (dbErr) {
    console.error('[etsy/callback] DB upsert error:', dbErr)
    return redirect(appUrl, 'etsy=error&reason=db_error')
  }

  return redirect(appUrl, 'etsy=connected')
}
