import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership, updateDesignSelection } from '@/lib/db/designs'
import { SelectDesignsSchema } from '@/lib/validation/schemas'

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()
    const body = await request.json()
    const parsed = SelectDesignsSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }
    const { project_id, design_ids, selected } = parsed.data
    const owned = await verifyProjectOwnership(project_id, user.id)
    if (!owned) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    await updateDesignSelection(project_id, design_ids, selected)
    return NextResponse.json({ ok: true })
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
