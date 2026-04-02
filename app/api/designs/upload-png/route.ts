// app/api/designs/upload-png/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership, createDesign } from '@/lib/db/designs'
import { uploadBuffer } from '@/lib/cloudinary/upload'
import { fileTypeFromBuffer } from 'file-type'

const MAX_PNG_SIZE = 10 * 1024 * 1024 // 10MB

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()
    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const projectId = formData.get('project_id') as string | null

    if (!file || !projectId) {
      return NextResponse.json({ error: 'file and project_id are required' }, { status: 400 })
    }

    const owned = await verifyProjectOwnership(projectId, user.id)
    if (!owned) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (file.size > MAX_PNG_SIZE) {
      return NextResponse.json({ error: 'File too large (max 10MB)' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const fileType = await fileTypeFromBuffer(buffer)

    if (!fileType || fileType.mime !== 'image/png') {
      return NextResponse.json({ error: 'Only PNG files are accepted' }, { status: 400 })
    }

    const uploaded = await uploadBuffer(buffer, `etsycratch/${projectId}/designs`)
    const design = await createDesign({
      project_id: projectId,
      source_type: 'png',
      original_url: uploaded.secure_url,
      cloudinary_public_id: uploaded.public_id,
      preview_url: uploaded.secure_url,
      status: 'loaded',
      is_selected: false,
      error_message: null,
    })

    return NextResponse.json(design, { status: 201 })
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
