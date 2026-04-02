// app/api/excel/upload/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership, createDesign } from '@/lib/db/designs'
import { fetchSafe } from '@/lib/ssrf/check-url'
import { uploadBuffer } from '@/lib/cloudinary/upload'
import { fileTypeFromBuffer } from 'file-type'
import * as XLSX from 'xlsx'

const MAX_EXCEL_SIZE = 5 * 1024 * 1024 // 5MB
const MAX_ROWS = 500
const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif']

function extractUrlsFromSheet(workbook: XLSX.WorkBook): string[] {
  const urls: string[] = []
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    const rows = XLSX.utils.sheet_to_json<unknown[]>(sheet, { header: 1 }) as unknown[][]
    for (const row of rows) {
      for (const cell of row) {
        if (typeof cell === 'string' && /^https?:\/\//i.test(cell.trim())) {
          urls.push(cell.trim())
        }
      }
    }
  }
  // Deduplicate, limit to MAX_ROWS
  return [...new Set(urls)].slice(0, MAX_ROWS)
}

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

    if (!file.name.toLowerCase().endsWith('.xlsx')) {
      return NextResponse.json({ error: 'Only .xlsx files are accepted' }, { status: 400 })
    }
    if (file.size > MAX_EXCEL_SIZE) {
      return NextResponse.json({ error: 'File too large (max 5MB)' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    let workbook: XLSX.WorkBook
    try {
      workbook = XLSX.read(buffer, { type: 'buffer' })
    } catch {
      return NextResponse.json({ error: 'Invalid or corrupted Excel file' }, { status: 400 })
    }

    const urls = extractUrlsFromSheet(workbook)
    if (urls.length === 0) {
      return NextResponse.json({ error: 'No image URLs found in the file' }, { status: 400 })
    }

    const results = await Promise.allSettled(
      urls.map(async (url) => {
        try {
          const imgBuffer = Buffer.from(await fetchSafe(url))
          const fileType = await fileTypeFromBuffer(imgBuffer)
          if (!fileType || !ALLOWED_IMAGE_TYPES.includes(fileType.mime)) {
            throw new Error('Not a supported image type')
          }
          const uploaded = await uploadBuffer(imgBuffer, `etsycratch/${projectId}/designs`)
          await createDesign({
            project_id: projectId,
            source_type: 'excel',
            original_url: url,
            cloudinary_public_id: uploaded.public_id,
            preview_url: uploaded.secure_url,
            status: 'loaded',
            is_selected: false,
            error_message: null,
          })
          return { url, status: 'loaded' as const, preview_url: uploaded.secure_url }
        } catch (err) {
          const message = err instanceof Error ? err.message : 'Fetch failed'
          await createDesign({
            project_id: projectId,
            source_type: 'excel',
            original_url: url,
            cloudinary_public_id: null,
            preview_url: null,
            status: 'failed',
            is_selected: false,
            error_message: message,
          })
          return { url, status: 'failed' as const, error: message }
        }
      })
    )

    const summary = results.map(r =>
      r.status === 'fulfilled' ? r.value : { url: '', status: 'failed' as const, error: 'Unexpected error' }
    )

    return NextResponse.json({ results: summary })
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
