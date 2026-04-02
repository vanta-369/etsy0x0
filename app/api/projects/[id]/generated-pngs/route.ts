// app/api/projects/[id]/generated-pngs/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { getGenerationPollData } from '@/lib/db/generation'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser()
    const { id: projectId } = await params

    const owned = await verifyProjectOwnership(projectId, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const data = await getGenerationPollData(projectId)
    return NextResponse.json(data)
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[generated-pngs] error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
