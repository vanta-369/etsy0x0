import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership, getDesignsByProject } from '@/lib/db/designs'

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser()
    const { id } = await params
    const owned = await verifyProjectOwnership(id, user.id)
    if (!owned) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const designs = await getDesignsByProject(id)
    return NextResponse.json(designs)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
