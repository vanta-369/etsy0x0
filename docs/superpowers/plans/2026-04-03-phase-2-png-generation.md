# ETSYcratch Phase 2 — PNG Generation Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Async PNG generation pipeline — job creation, Sharp processing, Cloudinary upload, polling, and download.

**Architecture:** POST returns 202 + jobId, waitUntil triggers internal runner, frontend polls every 3s, results shown in grid with download.

**Tech Stack:** Sharp (image processing), @vercel/functions (waitUntil), jszip (ZIP download), Cloudinary SDK, Supabase, Zod

---

## File Map

| Action | Path | Purpose |
|--------|------|---------|
| CREATE | `lib/db/generation.ts` | CRUD helpers for `design_generation_jobs` and `generated_pngs` tables |
| MODIFY | `.env.local` | Add `INTERNAL_SECRET` env var |
| CREATE | `lib/jobs/design-generation.ts` | Sharp processing logic: fetch → resize → pad → background → upload |
| CREATE | `lib/jobs/__tests__/design-generation.test.ts` | Unit tests for Sharp processing logic |
| CREATE | `app/api/designs/generate-pngs/route.ts` | POST: validate, auth, create job, return 202, fire waitUntil |
| CREATE | `app/api/jobs/run/design-generation/[id]/route.ts` | Internal POST runner: process designs, upload PNGs, update job |
| CREATE | `app/api/projects/[id]/generated-pngs/route.ts` | GET: polling endpoint returning job status + generated_pngs array |
| CREATE | `hooks/useGenerationJob.ts` | Client polling hook: polls every 3s, stops on completion or failure |
| CREATE | `components/generation/GenerationOptions.tsx` | Size / background / padding form controls |
| CREATE | `components/generation/GeneratedPngGrid.tsx` | Result grid with per-PNG download + ZIP download all |
| CREATE | `app/(dashboard)/projects/[id]/generation/page.tsx` | Generation page: options, generate button, progress, results |

---

## Task 1 — DB helpers for generation

**File:** `lib/db/generation.ts`

### Steps

- [ ] Create the file with all CRUD helpers needed by both the API route and the job runner.

```typescript
// lib/db/generation.ts
import { createServerClient, createServiceClient } from '@/lib/supabase/server'
import type { DesignGenerationJob, GeneratedPng, Design } from '@/types'

// ─── Job helpers ────────────────────────────────────────────────────────────

export interface CreateJobInput {
  project_id: string
  size: 512 | 1024 | 2048
  background: 'transparent' | 'white'
  padding: number
}

export async function createGenerationJob(
  input: CreateJobInput
): Promise<DesignGenerationJob> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('design_generation_jobs')
    .insert({ ...input, status: 'queued' })
    .select()
    .single()
  if (error) throw error
  return data
}

/** Used by the internal runner — bypasses RLS via service role. */
export async function getJobById(id: string): Promise<DesignGenerationJob | null> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('design_generation_jobs')
    .select('*')
    .eq('id', id)
    .single()
  if (error) return null
  return data
}

export async function updateJobStatus(
  id: string,
  status: DesignGenerationJob['status'],
  errorMessage?: string
): Promise<void> {
  const supabase = createServiceClient()
  const { error } = await supabase
    .from('design_generation_jobs')
    .update({
      status,
      ...(errorMessage !== undefined ? { error_message: errorMessage } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
  if (error) throw error
}

// ─── Selected designs ────────────────────────────────────────────────────────

/** Returns all is_selected designs for a project. Uses service role for runner. */
export async function getSelectedDesigns(projectId: string): Promise<Design[]> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('designs')
    .select('*')
    .eq('project_id', projectId)
    .eq('is_selected', true)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data
}

// ─── GeneratedPng helpers ────────────────────────────────────────────────────

export interface CreateGeneratedPngInput {
  project_id: string
  design_id: string
  background: string
  padding: number
}

export async function createGeneratedPng(
  input: CreateGeneratedPngInput
): Promise<GeneratedPng> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('generated_pngs')
    .insert({ ...input, status: 'processing' })
    .select()
    .single()
  if (error) throw error
  return data
}

export interface UpdateGeneratedPngInput {
  output_url?: string
  width?: number
  height?: number
  status: 'success' | 'failed'
  error_message?: string
}

export async function updateGeneratedPng(
  id: string,
  input: UpdateGeneratedPngInput
): Promise<void> {
  const supabase = createServiceClient()
  const { error } = await supabase
    .from('generated_pngs')
    .update(input)
    .eq('id', id)
  if (error) throw error
}

// ─── Polling query ───────────────────────────────────────────────────────────

export interface GenerationPollResult {
  job: DesignGenerationJob | null
  pngs: GeneratedPng[]
}

/** Called by the GET polling endpoint — uses anon client so RLS applies. */
export async function getGenerationPollData(
  projectId: string
): Promise<GenerationPollResult> {
  const supabase = await createServerClient()

  const [jobResult, pngsResult] = await Promise.all([
    supabase
      .from('design_generation_jobs')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    supabase
      .from('generated_pngs')
      .select('*')
      .eq('project_id', projectId)
      .order('created_at', { ascending: true }),
  ])

  if (jobResult.error) throw jobResult.error
  if (pngsResult.error) throw pngsResult.error

  return {
    job: jobResult.data,
    pngs: pngsResult.data ?? [],
  }
}
```

- [ ] Commit: `git add lib/db/generation.ts && git commit -m "feat: add generation DB helpers (jobs + generated_pngs CRUD)"`

---

## Task 2 — Add `INTERNAL_SECRET` to environment

**File:** `.env.local` (already exists; add the variable if absent)

### Steps

- [ ] Open `.env.local` and append the following line (generate a random value for local dev):

```
INTERNAL_SECRET=change_me_to_a_random_32_char_secret
```

- [ ] Also add the key name to `.env.local.example` (or `README.md` if that is the project's convention) so future developers know it is required.

- [ ] Commit: `git add .env.local.example && git commit -m "chore: document INTERNAL_SECRET env var"`

  > `.env.local` itself must NOT be committed — it is git-ignored.

---

## Task 3 — Sharp processing logic + tests

### 3a. Write the failing test first

**File:** `lib/jobs/__tests__/design-generation.test.ts`

- [ ] Create `lib/jobs/__tests__/` directory and write the test file:

```typescript
// lib/jobs/__tests__/design-generation.test.ts
import { describe, it, expect, vi, beforeEach } from 'vitest'
import sharp from 'sharp'

// We test the pure computation helpers independently of the Sharp pipeline
// so that tests run without real Cloudinary/network access.
import {
  computePaddedSize,
  buildSharpPipeline,
  type ProcessOptions,
} from '@/lib/jobs/design-generation'

describe('computePaddedSize', () => {
  it('returns target size when padding is 0', () => {
    const { inner } = computePaddedSize(1024, 0)
    expect(inner).toBe(1024)
  })

  it('reduces inner size by padding percentage on each side', () => {
    // 10% padding on each side → inner = 1024 * (1 - 0.10 * 2) = 1024 * 0.80 = 819
    const { inner } = computePaddedSize(1024, 10)
    expect(inner).toBe(Math.round(1024 * 0.8))
  })

  it('clamps inner size to at least 1px', () => {
    const { inner } = computePaddedSize(512, 50)
    // 50% padding on each side would be 0 — should clamp to 1
    expect(inner).toBeGreaterThanOrEqual(1)
  })

  it('returns target for all valid sizes', () => {
    for (const size of [512, 1024, 2048] as const) {
      const { target } = computePaddedSize(size, 5)
      expect(target).toBe(size)
    }
  })
})

describe('buildSharpPipeline', () => {
  it('returns a Sharp instance', async () => {
    // Create a minimal 10x10 white PNG buffer as input
    const inputBuffer = await sharp({
      create: { width: 10, height: 10, channels: 4, background: { r: 255, g: 255, b: 255, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const opts: ProcessOptions = {
      targetSize: 512,
      background: 'transparent',
      padding: 0,
    }

    const result = await buildSharpPipeline(inputBuffer, opts).toBuffer()
    expect(result).toBeInstanceOf(Buffer)
    expect(result.length).toBeGreaterThan(0)
  })

  it('produces a PNG of exact target dimensions', async () => {
    const inputBuffer = await sharp({
      create: { width: 300, height: 200, channels: 3, background: { r: 128, g: 64, b: 32 } },
    })
      .png()
      .toBuffer()

    const opts: ProcessOptions = { targetSize: 512, background: 'white', padding: 0 }
    const outputBuffer = await buildSharpPipeline(inputBuffer, opts).toBuffer()
    const meta = await sharp(outputBuffer).metadata()

    expect(meta.width).toBe(512)
    expect(meta.height).toBe(512)
    expect(meta.format).toBe('png')
  })

  it('applies padding so output is still target size', async () => {
    const inputBuffer = await sharp({
      create: { width: 100, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } },
    })
      .png()
      .toBuffer()

    const opts: ProcessOptions = { targetSize: 1024, background: 'white', padding: 10 }
    const outputBuffer = await buildSharpPipeline(inputBuffer, opts).toBuffer()
    const meta = await sharp(outputBuffer).metadata()

    expect(meta.width).toBe(1024)
    expect(meta.height).toBe(1024)
  })
})
```

- [ ] Run tests (expect failures — `buildSharpPipeline` and `computePaddedSize` do not exist yet):

```bash
npx vitest run lib/jobs/__tests__/design-generation.test.ts
```

### 3b. Implement the Sharp processing module

**File:** `lib/jobs/design-generation.ts`

- [ ] Create the implementation:

```typescript
// lib/jobs/design-generation.ts
import sharp from 'sharp'
import { fetchSafe } from '@/lib/ssrf/check-url'
import { uploadBuffer } from '@/lib/cloudinary/upload'
import type { CloudinaryUploadResult } from '@/lib/cloudinary/upload'

export interface ProcessOptions {
  targetSize: 512 | 1024 | 2048
  background: 'transparent' | 'white'
  padding: number // 0–20 (percentage of target size per side)
}

export interface PaddedSize {
  target: number
  inner: number // pixels available for the image content after padding
}

/**
 * Compute the pixel dimensions after applying symmetric padding.
 * padding=10 means 10% of target on each side, so content area = target * (1 - 0.20).
 */
export function computePaddedSize(targetSize: number, paddingPct: number): PaddedSize {
  const inner = Math.max(1, Math.round(targetSize * (1 - (paddingPct / 100) * 2)))
  return { target: targetSize, inner }
}

/**
 * Build the Sharp pipeline that:
 *  1. Resizes `inputBuffer` to fit within `inner x inner` (contain, no upscale beyond target)
 *  2. Extends canvas to `target x target` with the requested background
 *  3. Outputs PNG
 *
 * Returns a Sharp instance — callers can chain `.toBuffer()` or `.toFile()`.
 */
export function buildSharpPipeline(
  inputBuffer: Buffer,
  opts: ProcessOptions
): sharp.Sharp {
  const { target, inner } = computePaddedSize(opts.targetSize, opts.padding)

  const bgColor =
    opts.background === 'white'
      ? { r: 255, g: 255, b: 255, alpha: 1 }
      : { r: 0, g: 0, b: 0, alpha: 0 }

  return sharp(inputBuffer)
    .resize(inner, inner, {
      fit: 'contain',
      background: bgColor,
      withoutEnlargement: false, // allow upscale to fill inner area
    })
    .extend({
      top: Math.floor((target - inner) / 2),
      bottom: Math.ceil((target - inner) / 2),
      left: Math.floor((target - inner) / 2),
      right: Math.ceil((target - inner) / 2),
      background: bgColor,
    })
    .png()
}

export interface ProcessDesignResult {
  outputUrl: string
  width: number
  height: number
}

/**
 * Full pipeline for one design:
 *  1. Fetch design PNG from Cloudinary URL (SSRF-safe)
 *  2. Run Sharp processing
 *  3. Upload result to Cloudinary
 *  4. Return upload metadata
 */
export async function processDesign(
  sourceUrl: string,
  opts: ProcessOptions,
  cloudinaryFolder: string,
  publicId?: string
): Promise<ProcessDesignResult> {
  // 1. Fetch source image
  const arrayBuffer = await fetchSafe(sourceUrl, 20 * 1024 * 1024) // 20 MB max
  const inputBuffer = Buffer.from(arrayBuffer)

  // 2. Process with Sharp
  const outputBuffer = await buildSharpPipeline(inputBuffer, opts).toBuffer()

  // 3. Upload to Cloudinary
  const result: CloudinaryUploadResult = await uploadBuffer(
    outputBuffer,
    cloudinaryFolder,
    publicId
  )

  return {
    outputUrl: result.secure_url,
    width: result.width,
    height: result.height,
  }
}
```

- [ ] Run tests again (expect all to pass):

```bash
npx vitest run lib/jobs/__tests__/design-generation.test.ts
```

- [ ] Commit:

```bash
git add lib/jobs/design-generation.ts lib/jobs/__tests__/design-generation.test.ts
git commit -m "feat: Sharp processing logic with unit tests (computePaddedSize, buildSharpPipeline)"
```

---

## Task 4 — POST `/api/designs/generate-pngs`

**File:** `app/api/designs/generate-pngs/route.ts`

### Steps

- [ ] Create the route file:

```typescript
// app/api/designs/generate-pngs/route.ts
import { NextResponse } from 'next/server'
import { waitUntil } from '@vercel/functions'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { createGenerationJob } from '@/lib/db/generation'
import { GeneratePngsSchema } from '@/lib/validation/schemas'

export async function POST(request: Request) {
  try {
    // 1. Auth
    const user = await getAuthUser()

    // 2. Validate body
    const body = await request.json()
    const parsed = GeneratePngsSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }

    const { project_id, size, background, padding } = parsed.data

    // 3. Ownership check
    const owned = await verifyProjectOwnership(project_id, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // 4. Create the job record immediately
    const job = await createGenerationJob({ project_id, size, background, padding })

    // 5. Fire the internal runner asynchronously — does NOT block the response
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

    // 6. Return 202 immediately with jobId so the frontend can start polling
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
```

- [ ] Commit:

```bash
git add app/api/designs/generate-pngs/route.ts
git commit -m "feat: POST /api/designs/generate-pngs — creates job and fires waitUntil runner"
```

---

## Task 5 — Internal job runner route

**File:** `app/api/jobs/run/design-generation/[id]/route.ts`

### Steps

- [ ] Create the directory structure and route file:

```typescript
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
  // 1. Verify internal secret — this route must never be publicly accessible
  const secret = request.headers.get('x-internal-secret')
  if (!secret || secret !== process.env.INTERNAL_SECRET) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params

  // 2. Load the job
  const job = await getJobById(id)
  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  }

  // Guard against double-execution (e.g. retries)
  if (job.status !== 'queued') {
    return NextResponse.json({ message: 'Job already processed' }, { status: 200 })
  }

  // 3. Mark as processing
  await updateJobStatus(id, 'processing')

  // 4. Fetch selected designs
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

  // 5. Process each design
  const opts: ProcessOptions = {
    targetSize: job.size,
    background: job.background,
    padding: job.padding,
  }

  let successCount = 0
  let failCount = 0

  for (const design of designs) {
    // Create a generated_png record at 'processing' status before attempting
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

  // 6. Determine final job status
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
```

- [ ] Commit:

```bash
git add "app/api/jobs/run/design-generation/[id]/route.ts"
git commit -m "feat: internal job runner route for design PNG generation"
```

---

## Task 6 — GET polling endpoint

**File:** `app/api/projects/[id]/generated-pngs/route.ts`

### Steps

- [ ] Create the file:

```typescript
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
```

- [ ] Commit:

```bash
git add "app/api/projects/[id]/generated-pngs/route.ts"
git commit -m "feat: GET /api/projects/[id]/generated-pngs polling endpoint"
```

---

## Task 7 — Polling hook

**File:** `hooks/useGenerationJob.ts`

### Steps

- [ ] Create the file:

```typescript
// hooks/useGenerationJob.ts
'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import type { DesignGenerationJob, GeneratedPng } from '@/types'

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'partial_failed'])
const POLL_INTERVAL_MS = 3000

export interface GenerationJobState {
  job: DesignGenerationJob | null
  pngs: GeneratedPng[]
  polling: boolean
  error: string | null
}

/**
 * Polls GET /api/projects/[projectId]/generated-pngs every 3 seconds.
 * Stops automatically when the job reaches a terminal status.
 *
 * @param projectId - The project to poll for.
 * @param active    - Set to true to begin polling (e.g. after clicking Generate).
 */
export function useGenerationJob(
  projectId: string,
  active: boolean
): GenerationJobState & { refresh: () => Promise<void> } {
  const [job, setJob] = useState<DesignGenerationJob | null>(null)
  const [pngs, setPngs] = useState<GeneratedPng[]>([])
  const [polling, setPolling] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const stoppedRef = useRef(false)

  const stopPolling = useCallback(() => {
    if (intervalRef.current !== null) {
      clearInterval(intervalRef.current)
      intervalRef.current = null
    }
    setPolling(false)
  }, [])

  const fetchData = useCallback(async () => {
    try {
      const res = await fetch(`/api/projects/${projectId}/generated-pngs`)
      if (!res.ok) {
        setError('Failed to fetch generation status')
        stopPolling()
        return
      }

      const data: { job: DesignGenerationJob | null; pngs: GeneratedPng[] } =
        await res.json()

      setJob(data.job)
      setPngs(data.pngs)
      setError(null)

      // Stop polling once the job has reached a terminal state
      if (data.job && TERMINAL_STATUSES.has(data.job.status)) {
        stopPolling()
        stoppedRef.current = true
      }
    } catch {
      setError('Network error while polling')
      stopPolling()
    }
  }, [projectId, stopPolling])

  useEffect(() => {
    if (!active) return
    if (stoppedRef.current) return // already finished — don't restart

    setPolling(true)
    setError(null)

    // Fire immediately, then on interval
    void fetchData()

    intervalRef.current = setInterval(() => {
      void fetchData()
    }, POLL_INTERVAL_MS)

    return () => {
      if (intervalRef.current !== null) {
        clearInterval(intervalRef.current)
        intervalRef.current = null
      }
    }
  }, [active, fetchData])

  // Expose a manual refresh for use after triggering a new job
  const refresh = useCallback(async () => {
    stoppedRef.current = false
    await fetchData()
  }, [fetchData])

  return { job, pngs, polling, error, refresh }
}
```

- [ ] Commit:

```bash
git add hooks/useGenerationJob.ts
git commit -m "feat: useGenerationJob polling hook — polls every 3s, stops on terminal status"
```

---

## Task 8 — Generation options component

**File:** `components/generation/GenerationOptions.tsx`

### Steps

- [ ] Create the `components/generation/` directory and the component:

```typescript
// components/generation/GenerationOptions.tsx
'use client'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export interface GenerationValues {
  size: 512 | 1024 | 2048
  background: 'transparent' | 'white'
  padding: number
}

interface Props {
  values: GenerationValues
  onChange: (next: GenerationValues) => void
  onGenerate: () => void
  disabled: boolean
  selectedCount: number
}

const SIZE_OPTIONS = [
  { value: '512', label: '512 × 512 px' },
  { value: '1024', label: '1024 × 1024 px' },
  { value: '2048', label: '2048 × 2048 px' },
] as const

const PADDING_OPTIONS = [0, 5, 10, 15, 20] as const

export function GenerationOptions({
  values,
  onChange,
  onGenerate,
  disabled,
  selectedCount,
}: Props) {
  return (
    <div className="bg-white border rounded-lg p-6 space-y-6">
      <h2 className="text-lg font-semibold text-gray-900">Generation Options</h2>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
        {/* Size */}
        <div className="space-y-2">
          <Label htmlFor="gen-size">Output size</Label>
          <Select
            value={String(values.size)}
            onValueChange={(v) =>
              onChange({ ...values, size: Number(v) as 512 | 1024 | 2048 })
            }
            disabled={disabled}
          >
            <SelectTrigger id="gen-size" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SIZE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* Background */}
        <div className="space-y-2">
          <Label htmlFor="gen-bg">Background</Label>
          <Select
            value={values.background}
            onValueChange={(v) =>
              onChange({ ...values, background: v as 'transparent' | 'white' })
            }
            disabled={disabled}
          >
            <SelectTrigger id="gen-bg" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="transparent">Transparent</SelectItem>
              <SelectItem value="white">White</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* Padding */}
        <div className="space-y-2">
          <Label htmlFor="gen-padding">Padding</Label>
          <Select
            value={String(values.padding)}
            onValueChange={(v) => onChange({ ...values, padding: Number(v) })}
            disabled={disabled}
          >
            <SelectTrigger id="gen-padding" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PADDING_OPTIONS.map((p) => (
                <SelectItem key={p} value={String(p)}>
                  {p === 0 ? 'No padding' : `${p}% per side`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex items-center gap-4">
        <Button
          onClick={onGenerate}
          disabled={disabled || selectedCount === 0}
          className="min-w-[160px]"
        >
          {disabled ? 'Generating…' : `Generate ${selectedCount} PNG${selectedCount !== 1 ? 's' : ''}`}
        </Button>

        {selectedCount === 0 && (
          <p className="text-sm text-amber-600">
            No designs selected. Go back and select at least one.
          </p>
        )}
      </div>
    </div>
  )
}
```

- [ ] Commit:

```bash
git add components/generation/GenerationOptions.tsx
git commit -m "feat: GenerationOptions component — size/background/padding controls"
```

---

## Task 9 — Generated PNG grid + ZIP download

**File:** `components/generation/GeneratedPngGrid.tsx`

### Steps

- [ ] Create the component:

```typescript
// components/generation/GeneratedPngGrid.tsx
'use client'
import { useState } from 'react'
import JSZip from 'jszip'
import { Download, Loader2, XCircle, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { GeneratedPng, DesignGenerationJob } from '@/types'

interface Props {
  pngs: GeneratedPng[]
  job: DesignGenerationJob | null
}

async function downloadSingle(url: string, filename: string): Promise<void> {
  const res = await fetch(url)
  const blob = await res.blob()
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(objectUrl)
}

async function downloadAllAsZip(pngs: GeneratedPng[]): Promise<void> {
  const zip = new JSZip()
  const folder = zip.folder('generated-pngs')!

  await Promise.all(
    pngs
      .filter((p) => p.status === 'success' && p.output_url)
      .map(async (p, i) => {
        const res = await fetch(p.output_url!)
        const arrayBuffer = await res.arrayBuffer()
        folder.file(`design-${String(i + 1).padStart(3, '0')}.png`, arrayBuffer)
      })
  )

  const blob = await zip.generateAsync({ type: 'blob' })
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = 'generated-pngs.zip'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(objectUrl)
}

function StatusIcon({ status }: { status: GeneratedPng['status'] }) {
  if (status === 'processing') {
    return <Loader2 className="w-4 h-4 animate-spin text-blue-500" aria-label="Processing" />
  }
  if (status === 'success') {
    return <CheckCircle2 className="w-4 h-4 text-green-500" aria-label="Success" />
  }
  return <XCircle className="w-4 h-4 text-red-500" aria-label="Failed" />
}

export function GeneratedPngGrid({ pngs, job }: Props) {
  const [zipping, setZipping] = useState(false)

  const successPngs = pngs.filter((p) => p.status === 'success' && p.output_url)
  const isTerminal =
    job?.status === 'completed' ||
    job?.status === 'failed' ||
    job?.status === 'partial_failed'

  const handleDownloadAll = async () => {
    if (successPngs.length === 0) return
    setZipping(true)
    try {
      await downloadAllAsZip(successPngs)
    } finally {
      setZipping(false)
    }
  }

  if (pngs.length === 0 && !job) return null

  return (
    <div className="space-y-4">
      {/* Header row */}
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <h2 className="text-lg font-semibold text-gray-900">
            Generated PNGs
          </h2>
          {job && (
            <p className="text-sm text-gray-500">
              Status:{' '}
              <span
                className={
                  job.status === 'completed'
                    ? 'text-green-600 font-medium'
                    : job.status === 'failed'
                    ? 'text-red-600 font-medium'
                    : job.status === 'partial_failed'
                    ? 'text-amber-600 font-medium'
                    : 'text-blue-600 font-medium'
                }
              >
                {job.status}
              </span>
              {job.error_message && (
                <span className="ml-2 text-red-500">— {job.error_message}</span>
              )}
            </p>
          )}
        </div>

        {isTerminal && successPngs.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            onClick={handleDownloadAll}
            disabled={zipping}
            className="gap-2"
          >
            {zipping ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Download className="w-4 h-4" />
            )}
            {zipping ? 'Zipping…' : `Download all (${successPngs.length})`}
          </Button>
        )}
      </div>

      {/* Grid */}
      {pngs.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
          {pngs.map((png, i) => (
            <div
              key={png.id}
              className="group relative border rounded-lg overflow-hidden bg-gray-50"
            >
              {/* Checkerboard background for transparent images */}
              <div
                className="w-full aspect-square"
                style={{
                  backgroundImage:
                    'repeating-conic-gradient(#e5e7eb 0% 25%, white 0% 50%)',
                  backgroundSize: '16px 16px',
                }}
              >
                {png.output_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={png.output_url}
                    alt={`Generated PNG ${i + 1}`}
                    className="w-full h-full object-contain"
                    loading="lazy"
                  />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <StatusIcon status={png.status} />
                  </div>
                )}
              </div>

              {/* Overlay on hover */}
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-end justify-between p-2">
                <StatusIcon status={png.status} />
                {png.status === 'success' && png.output_url && (
                  <button
                    type="button"
                    aria-label={`Download PNG ${i + 1}`}
                    className="opacity-0 group-hover:opacity-100 transition-opacity bg-white rounded-md p-1 shadow hover:bg-gray-100"
                    onClick={() =>
                      downloadSingle(
                        png.output_url!,
                        `design-${String(i + 1).padStart(3, '0')}.png`
                      )
                    }
                  >
                    <Download className="w-4 h-4 text-gray-700" />
                  </button>
                )}
              </div>

              {/* Error tooltip */}
              {png.status === 'failed' && png.error_message && (
                <div className="absolute bottom-0 inset-x-0 bg-red-600 text-white text-xs px-2 py-1 truncate">
                  {png.error_message}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="border rounded-lg py-12 text-center text-gray-400">
          {job?.status === 'processing' || job?.status === 'queued'
            ? 'Processing designs…'
            : 'No results yet'}
        </div>
      )}
    </div>
  )
}
```

- [ ] Commit:

```bash
git add components/generation/GeneratedPngGrid.tsx
git commit -m "feat: GeneratedPngGrid component with per-PNG download and ZIP download all"
```

---

## Task 10 — Generation page

**File:** `app/(dashboard)/projects/[id]/generation/page.tsx`

### Steps

- [ ] Create the directory and page file:

```typescript
// app/(dashboard)/projects/[id]/generation/page.tsx
'use client'
import { useState, useCallback, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Loader2, ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { GenerationOptions } from '@/components/generation/GenerationOptions'
import type { GenerationValues } from '@/components/generation/GenerationOptions'
import { GeneratedPngGrid } from '@/components/generation/GeneratedPngGrid'
import { useGenerationJob } from '@/hooks/useGenerationJob'
import { useDesigns } from '@/hooks/useDesigns'

const DEFAULT_OPTIONS: GenerationValues = {
  size: 1024,
  background: 'transparent',
  padding: 5,
}

export default function GenerationPage() {
  const { id: projectId } = useParams<{ id: string }>()
  const router = useRouter()

  const { designs, loading: designsLoading } = useDesigns(projectId)
  const selectedDesigns = designs.filter((d) => d.is_selected)

  const [options, setOptions] = useState<GenerationValues>(DEFAULT_OPTIONS)
  const [generating, setGenerating] = useState(false)
  const [pollActive, setPollActive] = useState(false)

  const { job, pngs, polling, error: pollError, refresh } = useGenerationJob(
    projectId,
    pollActive
  )

  // When polling stops (terminal status reached), stop the generating spinner too
  useEffect(() => {
    if (
      job &&
      (job.status === 'completed' ||
        job.status === 'failed' ||
        job.status === 'partial_failed')
    ) {
      setGenerating(false)
      setPollActive(false)

      if (job.status === 'completed') {
        toast.success('PNG generation complete!')
      } else if (job.status === 'partial_failed') {
        toast.warning(`Generation finished with some failures: ${job.error_message}`)
      } else {
        toast.error(`Generation failed: ${job.error_message ?? 'Unknown error'}`)
      }
    }
  }, [job])

  const handleGenerate = useCallback(async () => {
    if (selectedDesigns.length === 0) {
      toast.error('Please select at least one design first')
      return
    }

    setGenerating(true)
    setPollActive(false) // reset in case of re-generation

    try {
      const res = await fetch('/api/designs/generate-pngs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project_id: projectId,
          size: options.size,
          background: options.background,
          padding: options.padding,
        }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const message =
          typeof data.error === 'string' ? data.error : 'Failed to start generation'
        toast.error(message)
        setGenerating(false)
        return
      }

      // 202 received — start polling
      await refresh()
      setPollActive(true)
    } catch {
      toast.error('Network error — could not start generation')
      setGenerating(false)
    }
  }, [options, projectId, selectedDesigns.length, refresh])

  const isIdle = !generating && !polling
  const showProgress =
    generating || polling || (job && job.status !== 'queued' && pngs.length > 0)

  return (
    <div className="space-y-6 pb-12">
      {/* Back navigation */}
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push(`/projects/${projectId}/designs`)}
          className="gap-1 text-gray-600"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to designs
        </Button>
      </div>

      <h1 className="text-2xl font-bold text-gray-900">Generate PNGs</h1>

      {/* Selected designs summary */}
      {designsLoading ? (
        <div className="flex items-center gap-2 text-gray-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading designs…
        </div>
      ) : (
        <p className="text-sm text-gray-600">
          {selectedDesigns.length === 0
            ? 'No designs selected.'
            : `${selectedDesigns.length} design${selectedDesigns.length !== 1 ? 's' : ''} selected for generation.`}
        </p>
      )}

      {/* Generation options */}
      <GenerationOptions
        values={options}
        onChange={setOptions}
        onGenerate={handleGenerate}
        disabled={generating || polling}
        selectedCount={selectedDesigns.length}
      />

      {/* Polling error */}
      {pollError && (
        <p className="text-sm text-red-600" role="alert">
          {pollError}
        </p>
      )}

      {/* Progress indicator */}
      {(generating || polling) && !isIdle && (
        <div className="flex items-center gap-3 py-3 px-4 bg-blue-50 border border-blue-200 rounded-lg">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600 shrink-0" />
          <div>
            <p className="text-sm font-medium text-blue-800">
              {generating && !polling ? 'Starting generation…' : 'Processing designs…'}
            </p>
            {pngs.length > 0 && (
              <p className="text-xs text-blue-600 mt-0.5">
                {pngs.filter((p) => p.status === 'success').length} of {pngs.length} complete
              </p>
            )}
          </div>
        </div>
      )}

      {/* Results grid */}
      {showProgress && (
        <GeneratedPngGrid pngs={pngs} job={job} />
      )}
    </div>
  )
}
```

- [ ] Commit:

```bash
git add "app/(dashboard)/projects/[id]/generation/page.tsx"
git commit -m "feat: generation page — options, generate trigger, progress polling, results grid"
```

---

## Final verification checklist

- [ ] Run full test suite: `npx vitest run`
- [ ] Verify TypeScript compilation: `npx tsc --noEmit`
- [ ] Run ESLint: `npx eslint app lib hooks components --ext .ts,.tsx`
- [ ] Confirm `INTERNAL_SECRET` is present in `.env.local` (any non-empty string)
- [ ] Start dev server (`npm run dev`) and manually test:
  - [ ] Navigate to a project with selected designs
  - [ ] The "Continue to Generation" button in the designs page (`SelectionBar`) routes to `/projects/[id]/generation`
  - [ ] Options controls render and accept input
  - [ ] Clicking Generate fires the POST, receives 202, begins polling
  - [ ] Progress bar appears while job is `processing`
  - [ ] Result grid populates as `generated_pngs` rows update
  - [ ] Individual PNG download works
  - [ ] "Download all" ZIP download works
  - [ ] Navigating away and back does not re-trigger polling for an already-completed job

---

## Environment variables summary

| Variable | Used by | Notes |
|----------|---------|-------|
| `INTERNAL_SECRET` | `app/api/designs/generate-pngs/route.ts` (sender) and `app/api/jobs/run/design-generation/[id]/route.ts` (receiver) | Must be identical in both. Any random 32+ char string. |
| `NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME` | `lib/cloudinary/upload.ts` | Already in Phase 1 |
| `CLOUDINARY_API_KEY` | `lib/cloudinary/upload.ts` | Already in Phase 1 |
| `CLOUDINARY_API_SECRET` | `lib/cloudinary/upload.ts` | Already in Phase 1 |
| `NEXT_PUBLIC_SUPABASE_URL` | All Supabase clients | Already in Phase 1 |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Anon client | Already in Phase 1 |
| `SUPABASE_SERVICE_ROLE_KEY` | `createServiceClient()` in runner | Already in Phase 1 |
