import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { createProject, getProjectsByUser } from '@/lib/db/projects'
import { CreateProjectSchema } from '@/lib/validation/schemas'

export async function GET() {
  try {
    const user = await getAuthUser()
    const projects = await getProjectsByUser(user.id)
    return NextResponse.json(projects)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()
    const body = await request.json()
    const parsed = CreateProjectSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }
    const project = await createProject(user.id, parsed.data.name, parsed.data.source_type)
    return NextResponse.json(project, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
