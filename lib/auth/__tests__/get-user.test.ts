import { describe, it, expect, vi } from 'vitest'

describe('getAuthUser', () => {
  it('throws when no session', async () => {
    vi.mock('@/lib/supabase/server', () => ({
      createServerClient: () => ({
        auth: {
          getUser: async () => ({ data: { user: null }, error: null }),
        },
      }),
    }))
    const { getAuthUser } = await import('@/lib/auth/get-user')
    await expect(getAuthUser()).rejects.toThrow('Unauthorized')
  })
})
