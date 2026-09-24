/**
 * GET /api/etsy/status
 *
 * Returns the current user's Etsy connection status.
 * Response: { connected: false }
 *        or { connected: true, etsy_user_id, shop_id, shop_name, connected_at }
 */

import { NextResponse }        from 'next/server'
import { getAuthUser }         from '@/lib/auth/get-user'
import { createServiceClient } from '@/lib/supabase/server'

export async function GET() {
  let userId: string
  try {
    const user = await getAuthUser()
    userId = user.id
  } catch {
    return NextResponse.json({ connected: false }, { status: 401 })
  }

  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('etsy_connections')
    .select('etsy_user_id, shop_id, shop_name, token_expires_at, created_at')
    .eq('user_id', userId)
    .maybeSingle()

  if (error || !data) {
    return NextResponse.json({ connected: false })
  }

  // Warn if token is already expired (client can prompt reconnect)
  const expired = data.token_expires_at
    ? new Date(data.token_expires_at).getTime() < Date.now()
    : false

  return NextResponse.json({
    connected:       true,
    etsy_user_id:    data.etsy_user_id,
    shop_id:         data.shop_id,
    shop_name:       data.shop_name,
    connected_at:    data.created_at,
    token_expires_at: data.token_expires_at,
    token_expired:   expired,
  })
}
