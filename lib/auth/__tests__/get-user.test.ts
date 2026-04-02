// lib/auth/__tests__/get-user.test.ts
import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/supabase/server', () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () => ({ data: { user: null }, error: null }),
    },
  }),
}))

describe('getAuthUser', () => {
  it('throws when no session', async () => {
    const { getAuthUser } = await import('@/lib/auth/get-user')
    await expect(getAuthUser()).rejects.toThrow('Unauthorized')
  })
})
