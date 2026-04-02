// app/api/jobs/run/design-generation/[id]/route.ts
import { NextResponse } from 'next/server'
import {
  getJobById,
  updateJobStatus,
  getSelectedDesigns,
  createGeneratedPng,
  updateGeneratedPng,
} from '@/lib/db/generation'
import { processDesign } from '@/lib/jobs/design-generation'
import type { ProcessOptions } from '@/lib/jobs/design-generation'

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const secret = request.headers.get('x-internal-secret')
  if (!secret || secret !== process.env.INTERNAL_SECRET) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params

  const job = await getJobById(id)
  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  }

  if (job.status !== 'queued') {
    return NextResponse.json({ message: 'Job already processed' }, { status: 200 })
  }

  await updateJobStatus(id, 'processing')

  let designs
  try {
    designs = await getSelectedDesigns(job.project_id)
  } catch (err) {
    console.error(`[runner:${id}] failed to fetch designs`, err)
    await updateJobStatus(id, 'failed', 'Failed to load selected designs')
    return NextResponse.json({ error: 'Failed to load designs' }, { status: 500 })
  }

  if (designs.length === 0) {
    await updateJobStatus(id, 'failed', 'No selected designs found')
    return NextResponse.json({ error: 'No selected designs' }, { status: 422 })
  }

  const opts: ProcessOptions = {
    targetSize: job.size,
    background: job.background,
    padding: job.padding,
  }

  let successCount = 0
  let failCount = 0

  for (const design of designs) {
    const record = await createGeneratedPng({
      project_id: job.project_id,
      design_id: design.id,
      background: job.background,
      padding: job.padding,
    })

    const sourceUrl = design.preview_url ?? design.original_url

    if (!sourceUrl) {
      await updateGeneratedPng(record.id, {
        status: 'failed',
        error_message: 'Design has no source URL',
      })
      failCount++
      continue
    }

    try {
      const result = await processDesign(
        sourceUrl,
        opts,
        `generated/${job.project_id}`,
        `generated_${design.id}_${job.size}`
      )

      await updateGeneratedPng(record.id, {
        status: 'success',
        output_url: result.outputUrl,
        width: result.width,
        height: result.height,
      })

      successCount++
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Processing failed'
      console.error(`[runner:${id}] design ${design.id} failed`, err)

      await updateGeneratedPng(record.id, {
        status: 'failed',
        error_message: message,
      })

      failCount++
    }
  }

  let finalStatus: 'completed' | 'failed' | 'partial_failed'
  if (failCount === 0) {
    finalStatus = 'completed'
  } else if (successCount === 0) {
    finalStatus = 'failed'
  } else {
    finalStatus = 'partial_failed'
  }

  const errorMsg =
    failCount > 0
      ? `${failCount} of ${designs.length} design(s) failed to process`
      : undefined

  await updateJobStatus(id, finalStatus, errorMsg)

  return NextResponse.json({
    status: finalStatus,
    successCount,
    failCount,
    total: designs.length,
  })
}
