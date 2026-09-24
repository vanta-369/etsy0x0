import { NextResponse } from 'next/server'
import { COOKIE_ACCESS, COOKIE_EXPIRES, COOKIE_REFRESH } from '@/lib/canva/client'

export const runtime = 'nodejs'

// Clears the stored Canva tokens so the next upload triggers a fresh OAuth
// flow — useful for switching between personal and team workspaces.
export async function POST() {
  const res = NextResponse.json({ ok: true })
  res.cookies.delete(COOKIE_ACCESS)
  res.cookies.delete(COOKIE_REFRESH)
  res.cookies.delete(COOKIE_EXPIRES)
  return res
}
