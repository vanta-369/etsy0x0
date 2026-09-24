/**
 * POST /api/etsy/disconnect
 *
 * Removes the current user's Etsy OAuth connection from the database.
 * Does not revoke the token on Etsy's side (Etsy has no revoke endpoint).
 */

import { NextResponse }        from 'next/server'
import { getAuthUser }         from '@/lib/auth/get-user'
import { createServiceClient } from '@/lib/supabase/server'

export async function POST() {
  let userId: string
  try {
    const user = await getAuthUser()
    userId = user.id
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const supabase = createServiceClient()
  const { error } = await supabase
    .from('etsy_connections')
    .delete()
    .eq('user_id', userId)

  if (error) {
    console.error('[etsy/disconnect] DB error:', error)
    return NextResponse.json({ error: 'Failed to disconnect' }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
}
