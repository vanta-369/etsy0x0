/**
 * lib/etsy/get-connection.ts
 *
 * Returns a valid Etsy connection for `userId`.
 * If the stored access token is expired (or within 2 min of expiry),
 * it is automatically refreshed and the DB row is updated before returning.
 *
 * Returns null if the user has no connection or the refresh fails.
 */

import { createServiceClient } from '@/lib/supabase/server'

export interface EtsyConnection {
  access_token:     string
  refresh_token:    string
  etsy_user_id:     string
  shop_id:          string | null
  shop_name:        string | null
  token_expires_at: string | null
}

const ETSY_TOKEN_URL = 'https://api.etsy.com/v3/public/oauth/token'
/** Refresh when fewer than this many seconds remain */
const REFRESH_BUFFER_SECS = 120

async function refreshAccessToken(
  userId: string,
  refreshToken: string,
): Promise<EtsyConnection | null> {
  const clientId = process.env.ETSY_CLIENT_ID
  if (!clientId) {
    console.error('[etsy] ETSY_CLIENT_ID not set — cannot refresh token')
    return null
  }

  const res = await fetch(ETSY_TOKEN_URL, {
    method:  'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body:    new URLSearchParams({
      grant_type:    'refresh_token',
      client_id:     clientId,
      refresh_token: refreshToken,
    }),
  })

  if (!res.ok) {
    const text = await res.text().catch(() => '')
    console.error('[etsy] token refresh failed:', res.status, text)
    return null
  }

  const { access_token, refresh_token: new_refresh, expires_in } = await res.json()

  if (!access_token) {
    console.error('[etsy] token refresh response missing access_token')
    return null
  }

  const expiresAt = typeof expires_in === 'number'
    ? new Date(Date.now() + expires_in * 1000).toISOString()
    : null

  // Persist updated tokens
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('etsy_connections')
    .update({
      access_token,
      refresh_token:    new_refresh ?? refreshToken,
      token_expires_at: expiresAt,
    })
    .eq('user_id', userId)
    .select('access_token, refresh_token, etsy_user_id, shop_id, shop_name, token_expires_at')
    .maybeSingle()

  if (error || !data) {
    console.error('[etsy] failed to persist refreshed token:', error)
    return null
  }

  console.log('[etsy] token refreshed successfully')
  return data as EtsyConnection
}

export async function getEtsyConnection(
  userId: string,
): Promise<EtsyConnection | null> {
  const supabase = createServiceClient()

  const { data, error } = await supabase
    .from('etsy_connections')
    .select('access_token, refresh_token, etsy_user_id, shop_id, shop_name, token_expires_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error || !data) return null

  const conn = data as EtsyConnection

  // Check expiry — refresh proactively if within REFRESH_BUFFER_SECS
  if (conn.token_expires_at) {
    const secsRemaining = (new Date(conn.token_expires_at).getTime() - Date.now()) / 1000
    if (secsRemaining < REFRESH_BUFFER_SECS) {
      console.log(`[etsy] token expires in ${Math.round(secsRemaining)}s — refreshing`)
      const refreshed = await refreshAccessToken(userId, conn.refresh_token)
      if (refreshed) return refreshed
      // If refresh fails return null so the caller can respond with 403
      return null
    }
  }

  return conn
}
