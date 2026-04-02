// app/api/designs/generate-pngs/route.ts
import { NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { createGenerationJob } from '@/lib/db/generation'
import { GeneratePngsSchema } from '@/lib/validation/schemas'

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()

    const body = await request.json()
    const parsed = GeneratePngsSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }

    const { project_id, size, background, padding } = parsed.data

    const owned = await verifyProjectOwnership(project_id, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const job = await createGenerationJob({ project_id, size, background, padding })

    const runnerUrl = new URL(
      `/api/jobs/run/design-generation/${job.id}`,
      request.url
    ).toString()

    waitUntil(
      fetch(runnerUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-internal-secret': process.env.INTERNAL_SECRET ?? '',
        },
      })
    )

    return NextResponse.json({ jobId: job.id }, { status: 202 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[generate-pngs] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
