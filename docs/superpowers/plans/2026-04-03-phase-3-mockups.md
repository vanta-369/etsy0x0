# ETSYcratch Phase 3 — Mockup Pipeline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Mockup pipeline — upload mockup images, place generated PNGs via Fabric.js editor, composite with Sharp, store outputs in Supabase Storage, poll for results.

**Architecture:** Upload → Placement editor (Fabric.js) → Generate button (POST 202 + waitUntil) → internal runner composites each mockup × design pair with Sharp → outputs stored in Supabase Storage `mockup-outputs` bucket → frontend polls every 3s → results shown in grid with signed URLs.

**Tech Stack:** Fabric.js v6 (placement editor), Sharp (composition), @vercel/functions (waitUntil), Supabase Storage (private buckets: `mockups` + `mockup-outputs`), Supabase DB (RLS), Zod

---

## File Map

| Action | Path | Purpose |
|--------|------|---------|
| INSTALL | `fabric` npm package | Fabric.js v6 canvas library for placement editor |
| CREATE | `lib/storage/mockups.ts` | Supabase Storage helpers: upload mockup, upload output, signed URLs |
| CREATE | `lib/db/mockups.ts` | CRUD for `mockups`, `mockup_placements`, `mockup_generation_jobs`, `mockup_outputs` |
| CREATE | `app/api/mockups/upload/route.ts` | POST: receive image, upload to Supabase Storage, create mockup record |
| CREATE | `app/api/mockups/save-placement/route.ts` | POST: upsert mockup_placements record |
| CREATE | `app/api/projects/[id]/mockups/route.ts` | GET: list mockups with signed URLs |
| CREATE | `app/api/mockups/[id]/signed-url/route.ts` | GET: fresh signed URL for Fabric.js editor background |
| CREATE | `app/api/mockups/generate/route.ts` | POST: create job, 202, waitUntil runner |
| CREATE | `app/api/jobs/run/mockup-generation/[id]/route.ts` | Internal POST runner: composite each pair, upload, save record |
| CREATE | `app/api/projects/[id]/mockup-outputs/route.ts` | GET: polling — job status + outputs array with signed URLs |
| CREATE | `hooks/useMockups.ts` | Fetch mockups list with signed URLs |
| CREATE | `hooks/useMockupJob.ts` | Polling hook for mockup generation job |
| CREATE | `components/mockups/MockupUploadZone.tsx` | Dropzone for PNG/JPG mockup images (max 10 MB) |
| CREATE | `components/mockups/MockupCard.tsx` | Mockup thumbnail, placement status, "Edit placement" button |
| CREATE | `components/mockups/PlacementEditor.tsx` | Fabric.js canvas: background + draggable design overlay + save |
| CREATE | `components/mockups/MockupOutputGrid.tsx` | Output grid with signed URL images |
| CREATE | `app/(dashboard)/projects/[id]/mockups/page.tsx` | Full mockups page |
| MODIFY | `app/(dashboard)/projects/[id]/generation/page.tsx` | Add "Continue to Mockups" button in results area |

---

## Task 1 — Install Fabric.js + note on Supabase Storage buckets

### Steps

- [ ] Install Fabric.js v6:

```bash
npm install fabric
```

- [ ] Ensure the following two **private** Supabase Storage buckets exist in your Supabase project (create via dashboard or migration):
  - `mockups` — stores uploaded mockup images
  - `mockup-outputs` — stores composited output PNGs

  Both buckets must be **private** (not public). All access is via server-generated signed URLs.

---

## Task 2 — Supabase Storage helpers (`lib/storage/mockups.ts`)

**File:** `lib/storage/mockups.ts`

### Steps

- [ ] Create the file with all storage helpers needed by upload, runner, and signed-URL routes.

```typescript
// lib/storage/mockups.ts
import { createServiceClient } from '@/lib/supabase/server'

const MOCKUPS_BUCKET = 'mockups'
const OUTPUTS_BUCKET = 'mockup-outputs'
const SIGNED_URL_EXPIRY = 3600 // 1 hour in seconds

// ─── Mockup image helpers ────────────────────────────────────────────────────

export interface UploadMockupResult {
  storagePath: string
  signedUrl: string
}

/**
 * Upload a mockup image buffer to the `mockups` bucket.
 * Path format: {projectId}/{mockupId}.{ext}
 */
export async function uploadMockupImage(
  projectId: string,
  mockupId: string,
  buffer: Buffer,
  mimeType: string
): Promise<UploadMockupResult> {
  const ext = mimeType === 'image/png' ? 'png' : 'jpg'
  const storagePath = `${projectId}/${mockupId}.${ext}`
  const supabase = createServiceClient()

  const { data, error } = await supabase.storage
    .from(MOCKUPS_BUCKET)
    .upload(storagePath, buffer, {
      contentType: mimeType,
      upsert: true,
    })

  if (error) throw new Error(`Mockup upload failed: ${error.message}`)

  const signedUrl = await getMockupSignedUrl(data.path)
  return { storagePath: data.path, signedUrl }
}

/**
 * Generate a fresh signed URL for a mockup image.
 */
export async function getMockupSignedUrl(storagePath: string): Promise<string> {
  const supabase = createServiceClient()
  const { data, error } = await supabase.storage
    .from(MOCKUPS_BUCKET)
    .createSignedUrl(storagePath, SIGNED_URL_EXPIRY)

  if (error || !data?.signedUrl) {
    throw new Error(`Failed to create signed URL for mockup: ${error?.message ?? 'unknown'}`)
  }

  return data.signedUrl
}

/**
 * Fetch the raw bytes of a mockup image via a fresh signed URL.
 * Uses regular fetch (not fetchSafe) — it's our own Supabase Storage.
 */
export async function fetchMockupBytes(storagePath: string): Promise<Buffer> {
  const signedUrl = await getMockupSignedUrl(storagePath)
  const res = await fetch(signedUrl)
  if (!res.ok) {
    throw new Error(`Failed to fetch mockup bytes: ${res.status}`)
  }
  const arrayBuffer = await res.arrayBuffer()
  return Buffer.from(arrayBuffer)
}

// ─── Mockup output helpers ───────────────────────────────────────────────────

export interface UploadOutputResult {
  storagePath: string
  signedUrl: string
}

/**
 * Upload a composited output PNG to the `mockup-outputs` bucket.
 * Path format: {projectId}/{mockupId}/{designId}.png
 */
export async function uploadMockupOutput(
  projectId: string,
  mockupId: string,
  designId: string,
  buffer: Buffer
): Promise<UploadOutputResult> {
  const storagePath = `${projectId}/${mockupId}/${designId}.png`
  const supabase = createServiceClient()

  const { data, error } = await supabase.storage
    .from(OUTPUTS_BUCKET)
    .upload(storagePath, buffer, {
      contentType: 'image/png',
      upsert: true,
    })

  if (error) throw new Error(`Output upload failed: ${error.message}`)

  const signedUrl = await getOutputSignedUrl(data.path)
  return { storagePath: data.path, signedUrl }
}

/**
 * Generate a fresh signed URL for a mockup output.
 */
export async function getOutputSignedUrl(storagePath: string): Promise<string> {
  const supabase = createServiceClient()
  const { data, error } = await supabase.storage
    .from(OUTPUTS_BUCKET)
    .createSignedUrl(storagePath, SIGNED_URL_EXPIRY)

  if (error || !data?.signedUrl) {
    throw new Error(`Failed to create signed URL for output: ${error?.message ?? 'unknown'}`)
  }

  return data.signedUrl
}
```

---

## Task 3 — DB helpers (`lib/db/mockups.ts`)

**File:** `lib/db/mockups.ts`

### Steps

- [ ] Create the file with all CRUD helpers needed by API routes and the internal runner.

```typescript
// lib/db/mockups.ts
import { createServerClient, createServiceClient } from '@/lib/supabase/server'
import type {
  Mockup,
  MockupPlacement,
  MockupGenerationJob,
  MockupOutput,
} from '@/types'

// ─── Mockup helpers ──────────────────────────────────────────────────────────

export interface CreateMockupInput {
  project_id: string
  storage_path: string
  preview_url?: string | null
}

export async function createMockup(input: CreateMockupInput): Promise<Mockup> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('mockups')
    .insert({ ...input, status: 'uploaded' })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function getMockupsByProject(projectId: string): Promise<Mockup[]> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('mockups')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data
}

/** Used by internal runner — bypasses RLS via service role. */
export async function getMockupsByProjectService(projectId: string): Promise<Mockup[]> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('mockups')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data
}

export async function getMockupById(id: string): Promise<Mockup | null> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('mockups')
    .select('*')
    .eq('id', id)
    .single()
  if (error) return null
  return data
}

// ─── Placement helpers ───────────────────────────────────────────────────────

export interface UpsertPlacementInput {
  project_id: string
  mockup_id: string
  x: number
  y: number
  scale: number
  reference_design_id?: string | null
  rotation?: number | null
}

/**
 * Upsert a placement record for a given mockup.
 * On conflict (mockup_id), update x/y/scale/reference_design_id/rotation/is_saved.
 */
export async function upsertMockupPlacement(
  input: UpsertPlacementInput
): Promise<MockupPlacement> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('mockup_placements')
    .upsert(
      {
        project_id: input.project_id,
        mockup_id: input.mockup_id,
        x: input.x,
        y: input.y,
        scale: input.scale,
        reference_design_id: input.reference_design_id ?? null,
        rotation: input.rotation ?? null,
        is_saved: true,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'mockup_id' }
    )
    .select()
    .single()
  if (error) throw error
  return data
}

export async function getPlacementByMockup(
  mockupId: string
): Promise<MockupPlacement | null> {
  const supabase = await createServerClient()
  const { data } = await supabase
    .from('mockup_placements')
    .select('*')
    .eq('mockup_id', mockupId)
    .single()
  return data ?? null
}

/** Used by internal runner — bypasses RLS. */
export async function getPlacementByMockupService(
  mockupId: string
): Promise<MockupPlacement | null> {
  const supabase = createServiceClient()
  const { data } = await supabase
    .from('mockup_placements')
    .select('*')
    .eq('mockup_id', mockupId)
    .single()
  return data ?? null
}

// ─── MockupGenerationJob helpers ─────────────────────────────────────────────

export async function createMockupJob(projectId: string): Promise<MockupGenerationJob> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('mockup_generation_jobs')
    .insert({ project_id: projectId, status: 'queued' })
    .select()
    .single()
  if (error) throw error
  return data
}

export async function getMockupJobById(id: string): Promise<MockupGenerationJob | null> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('mockup_generation_jobs')
    .select('*')
    .eq('id', id)
    .single()
  if (error) return null
  return data
}

export async function getLatestMockupJobForProject(
  projectId: string
): Promise<MockupGenerationJob | null> {
  const supabase = await createServerClient()
  const { data } = await supabase
    .from('mockup_generation_jobs')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: false })
    .limit(1)
    .single()
  return data ?? null
}

export async function updateMockupJobStatus(
  id: string,
  status: MockupGenerationJob['status'],
  errorMessage?: string
): Promise<void> {
  const supabase = createServiceClient()
  const { error } = await supabase
    .from('mockup_generation_jobs')
    .update({
      status,
      ...(errorMessage !== undefined ? { error_message: errorMessage } : {}),
      updated_at: new Date().toISOString(),
    })
    .eq('id', id)
  if (error) throw error
}

// ─── MockupOutput helpers ────────────────────────────────────────────────────

export interface CreateMockupOutputInput {
  project_id: string
  mockup_id: string
  design_id: string
  output_url?: string | null
  status: 'processing' | 'success' | 'failed'
  error_message?: string | null
}

export async function createMockupOutput(
  input: CreateMockupOutputInput
): Promise<MockupOutput> {
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('mockup_outputs')
    .insert(input)
    .select()
    .single()
  if (error) throw error
  return data
}

export interface UpdateMockupOutputInput {
  output_url?: string | null
  status: 'success' | 'failed'
  error_message?: string | null
}

export async function updateMockupOutput(
  id: string,
  input: UpdateMockupOutputInput
): Promise<void> {
  const supabase = createServiceClient()
  const { error } = await supabase
    .from('mockup_outputs')
    .update(input)
    .eq('id', id)
  if (error) throw error
}

export async function getMockupOutputsByProject(projectId: string): Promise<MockupOutput[]> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('mockup_outputs')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data
}
```

---

## Task 4 — Mockup upload API (`app/api/mockups/upload/route.ts`)

**File:** `app/api/mockups/upload/route.ts`

### Steps

- [ ] Create the POST route. Accepts `multipart/form-data` with fields `file` (the image) and `project_id`.

```typescript
// app/api/mockups/upload/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { uploadMockupImage } from '@/lib/storage/mockups'
import { createMockup } from '@/lib/db/mockups'

const ALLOWED_TYPES = new Set(['image/png', 'image/jpeg', 'image/jpg'])
const MAX_BYTES = 10 * 1024 * 1024 // 10 MB

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()

    let formData: FormData
    try {
      formData = await request.formData()
    } catch {
      return NextResponse.json({ error: 'Invalid form data' }, { status: 400 })
    }

    const file = formData.get('file')
    const projectId = formData.get('project_id')

    if (!projectId || typeof projectId !== 'string') {
      return NextResponse.json({ error: 'project_id is required' }, { status: 400 })
    }

    if (!file || !(file instanceof File)) {
      return NextResponse.json({ error: 'file is required' }, { status: 400 })
    }

    if (!ALLOWED_TYPES.has(file.type)) {
      return NextResponse.json(
        { error: 'Only PNG and JPEG images are allowed' },
        { status: 400 }
      )
    }

    if (file.size > MAX_BYTES) {
      return NextResponse.json({ error: 'File must be 10 MB or less' }, { status: 400 })
    }

    const owned = await verifyProjectOwnership(projectId, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Create a placeholder mockup record first to get the ID for the storage path
    const mockup = await createMockup({
      project_id: projectId,
      storage_path: '', // will be updated after upload
    })

    const arrayBuffer = await file.arrayBuffer()
    const buffer = Buffer.from(arrayBuffer)

    const { storagePath, signedUrl } = await uploadMockupImage(
      projectId,
      mockup.id,
      buffer,
      file.type
    )

    // Update the mockup record with the real storage path
    // We use the service client directly to avoid a round-trip through createMockup again
    const { createServiceClient } = await import('@/lib/supabase/server')
    const supabase = createServiceClient()
    const { data: updated, error: updateError } = await supabase
      .from('mockups')
      .update({ storage_path: storagePath, status: 'ready' })
      .eq('id', mockup.id)
      .select()
      .single()

    if (updateError) throw updateError

    return NextResponse.json(
      {
        mockup: updated,
        signedUrl,
      },
      { status: 201 }
    )
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[mockups/upload] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
```

---

## Task 5 — Save placement API (`app/api/mockups/save-placement/route.ts`)

**File:** `app/api/mockups/save-placement/route.ts`

### Steps

- [ ] Create the POST route. Validates auth and project ownership, then upserts the placement record.

```typescript
// app/api/mockups/save-placement/route.ts
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { getMockupById, upsertMockupPlacement } from '@/lib/db/mockups'

const SavePlacementSchema = z.object({
  mockup_id: z.string().uuid(),
  project_id: z.string().uuid(),
  x: z.number().finite(),
  y: z.number().finite(),
  scale: z.number().positive().finite(),
  reference_design_id: z.string().uuid().nullable().optional(),
  rotation: z.number().finite().nullable().optional(),
})

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()

    const body = await request.json()
    const parsed = SavePlacementSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }

    const { mockup_id, project_id, x, y, scale, reference_design_id, rotation } = parsed.data

    const owned = await verifyProjectOwnership(project_id, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    // Verify the mockup belongs to this project
    const mockup = await getMockupById(mockup_id)
    if (!mockup || mockup.project_id !== project_id) {
      return NextResponse.json({ error: 'Mockup not found' }, { status: 404 })
    }

    const placement = await upsertMockupPlacement({
      project_id,
      mockup_id,
      x,
      y,
      scale,
      reference_design_id: reference_design_id ?? null,
      rotation: rotation ?? null,
    })

    return NextResponse.json({ placement }, { status: 200 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[mockups/save-placement] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
```

---

## Task 6 — Mockups list + signed URL endpoints

### File A: `app/api/projects/[id]/mockups/route.ts`

- [ ] Create the GET route. Returns all mockups for a project with fresh signed URLs.

```typescript
// app/api/projects/[id]/mockups/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { getMockupsByProject, getPlacementByMockup } from '@/lib/db/mockups'
import { getMockupSignedUrl } from '@/lib/storage/mockups'
import type { Mockup, MockupPlacement } from '@/types'

export interface MockupWithMeta extends Mockup {
  signedUrl: string | null
  placement: MockupPlacement | null
}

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

    const mockups = await getMockupsByProject(projectId)

    const mockupsWithMeta: MockupWithMeta[] = await Promise.all(
      mockups.map(async (mockup) => {
        let signedUrl: string | null = null
        if (mockup.storage_path) {
          try {
            signedUrl = await getMockupSignedUrl(mockup.storage_path)
          } catch {
            signedUrl = null
          }
        }

        let placement: MockupPlacement | null = null
        try {
          placement = await getPlacementByMockup(mockup.id)
        } catch {
          placement = null
        }

        return { ...mockup, signedUrl, placement }
      })
    )

    return NextResponse.json({ mockups: mockupsWithMeta }, { status: 200 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[projects/mockups] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
```

### File B: `app/api/mockups/[id]/signed-url/route.ts`

- [ ] Create the GET route. Returns a fresh signed URL for a mockup image — used by the Fabric.js editor to load the background.

```typescript
// app/api/mockups/[id]/signed-url/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { getMockupById } from '@/lib/db/mockups'
import { getMockupSignedUrl } from '@/lib/storage/mockups'

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const user = await getAuthUser()
    const { id: mockupId } = await params

    const mockup = await getMockupById(mockupId)
    if (!mockup) {
      return NextResponse.json({ error: 'Mockup not found' }, { status: 404 })
    }

    const owned = await verifyProjectOwnership(mockup.project_id, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const signedUrl = await getMockupSignedUrl(mockup.storage_path)

    return NextResponse.json({ signedUrl }, { status: 200 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[mockups/signed-url] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
```

---

## Task 7 — Mockup generation POST + internal runner

### File A: `app/api/mockups/generate/route.ts`

- [ ] Create the POST route. Validates auth + ownership, creates a job, fires the internal runner via `waitUntil`, responds 202.

```typescript
// app/api/mockups/generate/route.ts
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { waitUntil } from '@vercel/functions'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import { createMockupJob } from '@/lib/db/mockups'

const GenerateMockupsSchema = z.object({
  project_id: z.string().uuid(),
})

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()

    const body = await request.json()
    const parsed = GenerateMockupsSchema.safeParse(body)
    if (!parsed.success) {
      return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 })
    }

    const { project_id } = parsed.data

    const owned = await verifyProjectOwnership(project_id, user.id)
    if (!owned) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    }

    const job = await createMockupJob(project_id)

    const runnerUrl = new URL(
      `/api/jobs/run/mockup-generation/${job.id}`,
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
    console.error('[mockups/generate] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
```

### File B: `app/api/jobs/run/mockup-generation/[id]/route.ts`

- [ ] Create the internal POST runner. Protected by `INTERNAL_SECRET`. For each mockup × generated_png pair, composites with Sharp, uploads to Supabase Storage, saves a `mockup_output` record.

```typescript
// app/api/jobs/run/mockup-generation/[id]/route.ts
import { NextResponse } from 'next/server'
import sharp from 'sharp'
import { fetchSafe } from '@/lib/ssrf/check-url'
import {
  getMockupJobById,
  updateMockupJobStatus,
  getMockupsByProjectService,
  getPlacementByMockupService,
  createMockupOutput,
  updateMockupOutput,
} from '@/lib/db/mockups'
import { fetchMockupBytes, uploadMockupOutput } from '@/lib/storage/mockups'

// ─── Types ───────────────────────────────────────────────────────────────────

interface GeneratedPngRow {
  id: string
  output_url: string | null
  status: string
}

// ─── Helper: fetch generated PNGs for a project ──────────────────────────────

async function getSuccessfulGeneratedPngs(projectId: string): Promise<GeneratedPngRow[]> {
  const { createServiceClient } = await import('@/lib/supabase/server')
  const supabase = createServiceClient()
  const { data, error } = await supabase
    .from('generated_pngs')
    .select('id, output_url, status')
    .eq('project_id', projectId)
    .eq('status', 'success')
    .not('output_url', 'is', null)
  if (error) throw error
  return data
}

// ─── Coordinate conversion ───────────────────────────────────────────────────

/**
 * Convert canvas-space coordinates to pixel coordinates.
 * canvasWidth is the display width used in Fabric.js.
 * actualWidth is the real pixel width of the mockup image.
 */
function toPixelCoords(
  canvasX: number,
  canvasY: number,
  canvasScale: number,
  canvasWidth: number,
  actualWidth: number,
  actualHeight: number,
  canvasHeight: number
): { pixelX: number; pixelY: number; pixelScale: number } {
  const scaleFactorX = actualWidth / canvasWidth
  const scaleFactorY = actualHeight / canvasHeight
  // Use X scale factor as the primary (canvas is proportional)
  const scaleFactor = scaleFactorX
  return {
    pixelX: Math.round(canvasX * scaleFactor),
    pixelY: Math.round(canvasY * scaleFactor),
    pixelScale: canvasScale * scaleFactor,
  }
}

// ─── Route handler ───────────────────────────────────────────────────────────

export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const secret = request.headers.get('x-internal-secret')
  if (!secret || secret !== process.env.INTERNAL_SECRET) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
  }

  const { id } = await params

  const job = await getMockupJobById(id)
  if (!job) {
    return NextResponse.json({ error: 'Job not found' }, { status: 404 })
  }

  if (job.status !== 'queued') {
    return NextResponse.json({ message: 'Job already processed' }, { status: 200 })
  }

  await updateMockupJobStatus(id, 'processing')

  // Fetch all mockups for this project
  let mockups
  try {
    mockups = await getMockupsByProjectService(job.project_id)
  } catch (err) {
    console.error(`[mockup-runner:${id}] failed to fetch mockups`, err)
    await updateMockupJobStatus(id, 'failed', 'Failed to load mockups')
    return NextResponse.json({ error: 'Failed to load mockups' }, { status: 500 })
  }

  if (mockups.length === 0) {
    await updateMockupJobStatus(id, 'failed', 'No mockups found for this project')
    return NextResponse.json({ error: 'No mockups found' }, { status: 422 })
  }

  // Fetch all successful generated PNGs for this project
  let generatedPngs
  try {
    generatedPngs = await getSuccessfulGeneratedPngs(job.project_id)
  } catch (err) {
    console.error(`[mockup-runner:${id}] failed to fetch generated PNGs`, err)
    await updateMockupJobStatus(id, 'failed', 'Failed to load generated PNGs')
    return NextResponse.json({ error: 'Failed to load generated PNGs' }, { status: 500 })
  }

  if (generatedPngs.length === 0) {
    await updateMockupJobStatus(id, 'failed', 'No generated PNGs found — generate PNGs first')
    return NextResponse.json({ error: 'No generated PNGs found' }, { status: 422 })
  }

  let successCount = 0
  let failCount = 0
  const total = mockups.length * generatedPngs.length

  for (const mockup of mockups) {
    // Fetch placement for this mockup
    const placement = await getPlacementByMockupService(mockup.id)
    if (!placement || !placement.is_saved) {
      console.warn(`[mockup-runner:${id}] mockup ${mockup.id} has no saved placement — skipping`)
      // Count each expected output as failed
      for (const _png of generatedPngs) {
        const record = await createMockupOutput({
          project_id: job.project_id,
          mockup_id: mockup.id,
          design_id: _png.id,
          status: 'failed',
          error_message: 'No saved placement for this mockup',
        })
        failCount++
        void record
      }
      continue
    }

    // Fetch mockup image bytes
    let mockupBuffer: Buffer
    try {
      mockupBuffer = await fetchMockupBytes(mockup.storage_path)
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to fetch mockup'
      console.error(`[mockup-runner:${id}] mockup ${mockup.id} fetch failed`, err)
      for (const _png of generatedPngs) {
        await createMockupOutput({
          project_id: job.project_id,
          mockup_id: mockup.id,
          design_id: _png.id,
          status: 'failed',
          error_message: message,
        })
        failCount++
      }
      continue
    }

    // Get actual mockup pixel dimensions
    let mockupMeta: { width: number; height: number }
    try {
      const metadata = await sharp(mockupBuffer).metadata()
      if (!metadata.width || !metadata.height) throw new Error('Missing mockup dimensions')
      mockupMeta = { width: metadata.width, height: metadata.height }
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Failed to read mockup metadata'
      console.error(`[mockup-runner:${id}] mockup ${mockup.id} metadata failed`, err)
      for (const _png of generatedPngs) {
        await createMockupOutput({
          project_id: job.project_id,
          mockup_id: mockup.id,
          design_id: _png.id,
          status: 'failed',
          error_message: message,
        })
        failCount++
      }
      continue
    }

    // The Fabric.js canvas is constrained to CANVAS_DISPLAY_WIDTH (700px).
    // Placements are saved in canvas-space coordinates.
    const CANVAS_DISPLAY_WIDTH = 700
    const canvasAspect = mockupMeta.height / mockupMeta.width
    const CANVAS_DISPLAY_HEIGHT = Math.round(CANVAS_DISPLAY_WIDTH * canvasAspect)

    for (const png of generatedPngs) {
      // Create output record in processing state
      const outputRecord = await createMockupOutput({
        project_id: job.project_id,
        mockup_id: mockup.id,
        design_id: png.id,
        status: 'processing',
      })

      try {
        if (!png.output_url) throw new Error('Generated PNG has no output URL')

        // Fetch generated PNG bytes via SSRF-safe fetch (Cloudinary URL)
        const pngArrayBuffer = await fetchSafe(png.output_url, 20 * 1024 * 1024)
        const pngBuffer = Buffer.from(pngArrayBuffer)

        // Get design dimensions
        const pngMeta = await sharp(pngBuffer).metadata()
        if (!pngMeta.width || !pngMeta.height) throw new Error('Missing PNG dimensions')

        // Convert canvas coords to pixel coords
        const { pixelX, pixelY, pixelScale } = toPixelCoords(
          placement.x,
          placement.y,
          placement.scale,
          CANVAS_DISPLAY_WIDTH,
          mockupMeta.width,
          mockupMeta.height,
          CANVAS_DISPLAY_HEIGHT
        )

        // Resize the design PNG to scaled pixel dimensions
        const scaledWidth = Math.max(1, Math.round(pngMeta.width * pixelScale))
        const scaledHeight = Math.max(1, Math.round(pngMeta.height * pixelScale))

        const resizedPngBuffer = await sharp(pngBuffer)
          .resize(scaledWidth, scaledHeight, { fit: 'fill' })
          .png()
          .toBuffer()

        // Composite onto mockup
        const composited = await sharp(mockupBuffer)
          .composite([
            {
              input: resizedPngBuffer,
              left: Math.max(0, pixelX),
              top: Math.max(0, pixelY),
            },
          ])
          .png()
          .toBuffer()

        // Upload to Supabase Storage
        const { storagePath } = await uploadMockupOutput(
          job.project_id,
          mockup.id,
          png.id,
          composited
        )

        await updateMockupOutput(outputRecord.id, {
          status: 'success',
          output_url: storagePath,
        })

        successCount++
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Composition failed'
        console.error(
          `[mockup-runner:${id}] mockup ${mockup.id} × design ${png.id} failed`,
          err
        )
        await updateMockupOutput(outputRecord.id, {
          status: 'failed',
          error_message: message,
        })
        failCount++
      }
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
      ? `${failCount} of ${total} output(s) failed to compose`
      : undefined

  await updateMockupJobStatus(id, finalStatus, errorMsg)

  return NextResponse.json({
    status: finalStatus,
    successCount,
    failCount,
    total,
  })
}
```

---

## Task 8 — Mockup outputs polling endpoint (`app/api/projects/[id]/mockup-outputs/route.ts`)

**File:** `app/api/projects/[id]/mockup-outputs/route.ts`

### Steps

- [ ] Create the GET route. Returns the latest mockup generation job and all output records with fresh signed URLs. The frontend polls this every 3s.

```typescript
// app/api/projects/[id]/mockup-outputs/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership } from '@/lib/db/designs'
import {
  getLatestMockupJobForProject,
  getMockupOutputsByProject,
} from '@/lib/db/mockups'
import { getOutputSignedUrl } from '@/lib/storage/mockups'
import type { MockupOutput, MockupGenerationJob } from '@/types'

export interface MockupOutputWithUrl extends MockupOutput {
  signedUrl: string | null
}

export interface MockupOutputsResponse {
  job: MockupGenerationJob | null
  outputs: MockupOutputWithUrl[]
}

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

    const [job, outputs] = await Promise.all([
      getLatestMockupJobForProject(projectId),
      getMockupOutputsByProject(projectId),
    ])

    const outputsWithUrls: MockupOutputWithUrl[] = await Promise.all(
      outputs.map(async (output) => {
        let signedUrl: string | null = null
        if (output.output_url && output.status === 'success') {
          try {
            signedUrl = await getOutputSignedUrl(output.output_url)
          } catch {
            signedUrl = null
          }
        }
        return { ...output, signedUrl }
      })
    )

    const response: MockupOutputsResponse = { job, outputs: outputsWithUrls }
    return NextResponse.json(response, { status: 200 })
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Internal error'
    if (message === 'Unauthorized') {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }
    console.error('[projects/mockup-outputs] unexpected error', err)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
```

---

## Task 9 — Hooks (`hooks/useMockups.ts` + `hooks/useMockupJob.ts`)

### File A: `hooks/useMockups.ts`

- [ ] Create the hook that fetches the mockups list for a project.

```typescript
// hooks/useMockups.ts
'use client'
import { useState, useEffect, useCallback } from 'react'
import type { Mockup, MockupPlacement } from '@/types'

export interface MockupWithMeta extends Mockup {
  signedUrl: string | null
  placement: MockupPlacement | null
}

export interface UseMockupsResult {
  mockups: MockupWithMeta[]
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
}

export function useMockups(projectId: string): UseMockupsResult {
  const [mockups, setMockups] = useState<MockupWithMeta[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchMockups = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`/api/projects/${projectId}/mockups`)
      if (!res.ok) {
        setError('Failed to load mockups')
        return
      }
      const data: { mockups: MockupWithMeta[] } = await res.json()
      setMockups(data.mockups)
    } catch {
      setError('Network error while loading mockups')
    } finally {
      setLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    void fetchMockups()
  }, [fetchMockups])

  return { mockups, loading, error, refresh: fetchMockups }
}
```

### File B: `hooks/useMockupJob.ts`

- [ ] Create the polling hook for mockup generation. Mirrors the pattern of `useGenerationJob`.

```typescript
// hooks/useMockupJob.ts
'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import type { MockupGenerationJob } from '@/types'
import type { MockupOutputWithUrl } from '@/app/api/projects/[id]/mockup-outputs/route'

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'partial_failed'])
const POLL_INTERVAL_MS = 3000

export interface MockupJobState {
  job: MockupGenerationJob | null
  outputs: MockupOutputWithUrl[]
  polling: boolean
  error: string | null
}

export function useMockupJob(
  projectId: string,
  active: boolean
): MockupJobState & { refresh: () => Promise<void> } {
  const [job, setJob] = useState<MockupGenerationJob | null>(null)
  const [outputs, setOutputs] = useState<MockupOutputWithUrl[]>([])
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
      const res = await fetch(`/api/projects/${projectId}/mockup-outputs`)
      if (!res.ok) {
        setError('Failed to fetch mockup generation status')
        stopPolling()
        return
      }

      const data: { job: MockupGenerationJob | null; outputs: MockupOutputWithUrl[] } =
        await res.json()

      setJob(data.job)
      setOutputs(data.outputs)
      setError(null)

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
    if (stoppedRef.current) return

    setPolling(true)
    setError(null)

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

  const refresh = useCallback(async () => {
    stoppedRef.current = false
    await fetchData()
  }, [fetchData])

  return { job, outputs, polling, error, refresh }
}
```

---

## Task 10 — MockupUploadZone + MockupCard components

### File A: `components/mockups/MockupUploadZone.tsx`

- [ ] Create the dropzone component for uploading mockup images.

```typescript
// components/mockups/MockupUploadZone.tsx
'use client'
import { useCallback, useState, useRef } from 'react'
import { Upload, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface MockupUploadZoneProps {
  projectId: string
  onUploaded: () => void
  disabled?: boolean
}

const ALLOWED_TYPES = ['image/png', 'image/jpeg', 'image/jpg']
const MAX_BYTES = 10 * 1024 * 1024

export function MockupUploadZone({
  projectId,
  onUploaded,
  disabled = false,
}: MockupUploadZoneProps) {
  const [uploading, setUploading] = useState(false)
  const [dragOver, setDragOver] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)

  const upload = useCallback(
    async (file: File) => {
      setError(null)

      if (!ALLOWED_TYPES.includes(file.type)) {
        setError('Only PNG and JPEG files are allowed.')
        return
      }

      if (file.size > MAX_BYTES) {
        setError('File must be 10 MB or less.')
        return
      }

      setUploading(true)
      try {
        const formData = new FormData()
        formData.append('file', file)
        formData.append('project_id', projectId)

        const res = await fetch('/api/mockups/upload', {
          method: 'POST',
          body: formData,
        })

        if (!res.ok) {
          const data = await res.json().catch(() => ({}))
          const message = typeof data.error === 'string' ? data.error : 'Upload failed'
          setError(message)
          return
        }

        onUploaded()
      } catch {
        setError('Network error — upload failed')
      } finally {
        setUploading(false)
      }
    },
    [projectId, onUploaded]
  )

  const handleDrop = useCallback(
    (e: React.DragEvent<HTMLDivElement>) => {
      e.preventDefault()
      setDragOver(false)
      const file = e.dataTransfer.files[0]
      if (file) void upload(file)
    },
    [upload]
  )

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0]
      if (file) void upload(file)
      // Reset input so same file can be re-uploaded
      e.target.value = ''
    },
    [upload]
  )

  return (
    <div className="space-y-2">
      <div
        role="button"
        tabIndex={0}
        aria-label="Upload mockup image"
        onClick={() => !disabled && !uploading && inputRef.current?.click()}
        onKeyDown={(e) => {
          if ((e.key === 'Enter' || e.key === ' ') && !disabled && !uploading) {
            inputRef.current?.click()
          }
        }}
        onDragOver={(e) => {
          e.preventDefault()
          if (!disabled && !uploading) setDragOver(true)
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={handleDrop}
        className={cn(
          'flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-6 py-10 transition-colors',
          dragOver
            ? 'border-blue-500 bg-blue-50'
            : 'border-gray-300 bg-gray-50 hover:border-gray-400 hover:bg-gray-100',
          (disabled || uploading) && 'pointer-events-none opacity-60'
        )}
      >
        <input
          ref={inputRef}
          type="file"
          accept="image/png,image/jpeg,image/jpg"
          className="hidden"
          onChange={handleChange}
          disabled={disabled || uploading}
        />

        {uploading ? (
          <>
            <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
            <p className="text-sm text-gray-600">Uploading…</p>
          </>
        ) : (
          <>
            <Upload className="h-8 w-8 text-gray-400" />
            <div className="text-center">
              <p className="text-sm font-medium text-gray-700">
                Drop a mockup image here, or{' '}
                <span className="text-blue-600 underline underline-offset-2">browse</span>
              </p>
              <p className="mt-1 text-xs text-gray-500">PNG or JPEG, max 10 MB</p>
            </div>
          </>
        )}
      </div>

      {error && (
        <p className="text-sm text-red-600" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}
```

### File B: `components/mockups/MockupCard.tsx`

- [ ] Create the card component displaying a mockup thumbnail, its placement status, and an "Edit placement" button.

```typescript
// components/mockups/MockupCard.tsx
'use client'
import Image from 'next/image'
import { CheckCircle2, AlertCircle, Edit2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { MockupWithMeta } from '@/hooks/useMockups'

interface MockupCardProps {
  mockup: MockupWithMeta
  isSelected: boolean
  onEditPlacement: (mockup: MockupWithMeta) => void
}

export function MockupCard({ mockup, isSelected, onEditPlacement }: MockupCardProps) {
  const hasPlacement = !!mockup.placement?.is_saved

  return (
    <div
      className={`relative flex flex-col overflow-hidden rounded-xl border bg-white shadow-sm transition-all ${
        isSelected ? 'ring-2 ring-blue-500' : 'hover:shadow-md'
      }`}
    >
      {/* Thumbnail */}
      <div className="relative h-44 w-full bg-gray-100">
        {mockup.signedUrl ? (
          <Image
            src={mockup.signedUrl}
            alt="Mockup"
            fill
            sizes="(max-width: 768px) 100vw, 33vw"
            className="object-contain"
            unoptimized // signed URLs expire; skip Next.js image optimization cache
          />
        ) : (
          <div className="flex h-full items-center justify-center">
            <AlertCircle className="h-8 w-8 text-gray-300" />
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between gap-2 px-3 py-2">
        {/* Placement status badge */}
        <span
          className={`flex items-center gap-1 text-xs font-medium ${
            hasPlacement ? 'text-green-600' : 'text-gray-400'
          }`}
        >
          {hasPlacement ? (
            <>
              <CheckCircle2 className="h-3.5 w-3.5" />
              Placed
            </>
          ) : (
            <>
              <AlertCircle className="h-3.5 w-3.5" />
              No placement
            </>
          )}
        </span>

        <Button
          variant="ghost"
          size="sm"
          onClick={() => onEditPlacement(mockup)}
          className="h-7 gap-1 px-2 text-xs text-gray-600 hover:text-gray-900"
        >
          <Edit2 className="h-3.5 w-3.5" />
          Edit placement
        </Button>
      </div>
    </div>
  )
}
```

---

## Task 11 — PlacementEditor component (`components/mockups/PlacementEditor.tsx`)

**File:** `components/mockups/PlacementEditor.tsx`

### Steps

- [ ] Create the Fabric.js placement editor. The mockup image is the non-selectable background. The selected generated PNG is a draggable/scalable overlay. The save button reads current position/scale and POSTs to `/api/mockups/save-placement`.

```typescript
// components/mockups/PlacementEditor.tsx
'use client'
import { useEffect, useRef, useState, useCallback } from 'react'
import { Canvas, FabricImage } from 'fabric'
import { Loader2, Save, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { toast } from 'sonner'
import type { GeneratedPng } from '@/types'
import type { MockupWithMeta } from '@/hooks/useMockups'

// The canvas is constrained to this display width. Placements are saved in
// canvas-space coordinates. The runner converts these back to pixel coordinates
// using the actual mockup image dimensions.
const CANVAS_DISPLAY_WIDTH = 700

interface PlacementEditorProps {
  mockup: MockupWithMeta
  referenceDesign: GeneratedPng | null
  onSaved: () => void
  onClose: () => void
}

export function PlacementEditor({
  mockup,
  referenceDesign,
  onSaved,
  onClose,
}: PlacementEditorProps) {
  const canvasElRef = useRef<HTMLCanvasElement>(null)
  const fabricRef = useRef<Canvas | null>(null)
  const designImageRef = useRef<FabricImage | null>(null)

  const [canvasHeight, setCanvasHeight] = useState(500)
  const [loadingBackground, setLoadingBackground] = useState(true)
  const [loadingDesign, setLoadingDesign] = useState(false)
  const [saving, setSaving] = useState(false)
  const [backgroundUrl, setBackgroundUrl] = useState<string | null>(null)

  // ── Fetch fresh signed URL for the mockup background ──────────────────────
  useEffect(() => {
    let cancelled = false
    async function loadUrl() {
      setLoadingBackground(true)
      try {
        const res = await fetch(`/api/mockups/${mockup.id}/signed-url`)
        if (!res.ok) throw new Error('Failed to fetch signed URL')
        const { signedUrl } = await res.json()
        if (!cancelled) setBackgroundUrl(signedUrl)
      } catch {
        if (!cancelled) toast.error('Could not load mockup image')
      } finally {
        if (!cancelled) setLoadingBackground(false)
      }
    }
    void loadUrl()
    return () => { cancelled = true }
  }, [mockup.id])

  // ── Initialise Fabric.js canvas ───────────────────────────────────────────
  useEffect(() => {
    if (!canvasElRef.current || !backgroundUrl) return

    // Derive canvas height from aspect ratio (we'll update after image loads)
    const canvas = new Canvas(canvasElRef.current, {
      width: CANVAS_DISPLAY_WIDTH,
      height: canvasHeight,
      selection: false,
    })
    fabricRef.current = canvas

    // Load background image
    FabricImage.fromURL(backgroundUrl, { crossOrigin: 'anonymous' }).then((img) => {
      if (!img) return

      const imgWidth = img.width ?? CANVAS_DISPLAY_WIDTH
      const imgHeight = img.height ?? canvasHeight
      const scale = CANVAS_DISPLAY_WIDTH / imgWidth
      const displayHeight = Math.round(imgHeight * scale)

      setCanvasHeight(displayHeight)
      canvas.setDimensions({ width: CANVAS_DISPLAY_WIDTH, height: displayHeight })

      img.set({
        left: 0,
        top: 0,
        scaleX: scale,
        scaleY: scale,
        selectable: false,
        evented: false,
        hoverCursor: 'default',
      })

      canvas.backgroundImage = img
      canvas.renderAll()
    })

    return () => {
      canvas.dispose()
      fabricRef.current = null
    }
  }, [backgroundUrl]) // eslint-disable-line react-hooks/exhaustive-deps — canvasHeight intentionally excluded

  // ── Load design overlay when referenceDesign changes ─────────────────────
  useEffect(() => {
    const canvas = fabricRef.current
    if (!canvas || !referenceDesign?.output_url) return

    // Remove previous design image
    if (designImageRef.current) {
      canvas.remove(designImageRef.current)
      designImageRef.current = null
    }

    setLoadingDesign(true)

    FabricImage.fromURL(referenceDesign.output_url, { crossOrigin: 'anonymous' }).then((img) => {
      if (!img || !fabricRef.current) return

      // Scale design to 30% of canvas width as a sensible default
      const defaultScale = (CANVAS_DISPLAY_WIDTH * 0.3) / (img.width ?? 1)

      // Restore saved placement if available
      const placement = mockup.placement
      const initX = placement ? placement.x : CANVAS_DISPLAY_WIDTH / 2 - (img.width ?? 0) * defaultScale / 2
      const initY = placement ? placement.y : canvasHeight / 2 - (img.height ?? 0) * defaultScale / 2
      const initScale = placement ? placement.scale : defaultScale

      img.set({
        left: initX,
        top: initY,
        scaleX: initScale,
        scaleY: initScale,
        hasControls: true,
        hasBorders: true,
        selectable: true,
        evented: true,
        cornerColor: '#3b82f6',
        borderColor: '#3b82f6',
        transparentCorners: false,
      })

      // Lock rotation to keep it simple (rotation can be a future enhancement)
      img.setControlsVisibility({ mtr: false })

      fabricRef.current.add(img)
      fabricRef.current.setActiveObject(img)
      fabricRef.current.renderAll()

      designImageRef.current = img
      setLoadingDesign(false)
    })
  }, [referenceDesign, mockup.placement, canvasHeight])

  // ── Save placement ────────────────────────────────────────────────────────
  const handleSave = useCallback(async () => {
    const img = designImageRef.current
    if (!img) {
      toast.error('No design placed on canvas yet')
      return
    }

    const x = img.left ?? 0
    const y = img.top ?? 0
    // Use scaleX as the uniform scale (both axes should match unless user distorted)
    const scale = img.scaleX ?? 1

    setSaving(true)
    try {
      const res = await fetch('/api/mockups/save-placement', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mockup_id: mockup.id,
          project_id: mockup.project_id,
          x,
          y,
          scale,
          reference_design_id: referenceDesign?.id ?? null,
        }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const message = typeof data.error === 'string' ? data.error : 'Failed to save placement'
        toast.error(message)
        return
      }

      toast.success('Placement saved')
      onSaved()
    } catch {
      toast.error('Network error — could not save placement')
    } finally {
      setSaving(false)
    }
  }, [mockup.id, mockup.project_id, referenceDesign, onSaved])

  return (
    <div className="flex flex-col gap-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-gray-900">Edit Placement</h2>
        <Button variant="ghost" size="icon" onClick={onClose} aria-label="Close editor">
          <X className="h-4 w-4" />
        </Button>
      </div>

      {/* Canvas area */}
      <div className="relative overflow-hidden rounded-lg border border-gray-200 bg-gray-50">
        {(loadingBackground || loadingDesign) && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-white/70">
            <Loader2 className="h-8 w-8 animate-spin text-blue-500" />
          </div>
        )}
        <canvas ref={canvasElRef} />
      </div>

      {/* Helper text */}
      <p className="text-xs text-gray-500">
        Drag and resize the design overlay to position it on the mockup. Use the corner handles to
        scale. Click{' '}
        <span className="font-medium text-gray-700">Save placement</span> when done.
      </p>

      {/* Actions */}
      <div className="flex items-center justify-end gap-3">
        <Button variant="outline" onClick={onClose} disabled={saving}>
          Cancel
        </Button>
        <Button
          onClick={handleSave}
          disabled={saving || loadingBackground || !referenceDesign}
          className="gap-2"
        >
          {saving ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Save className="h-4 w-4" />
          )}
          Save placement
        </Button>
      </div>
    </div>
  )
}
```

---

## Task 12 — MockupOutputGrid component (`components/mockups/MockupOutputGrid.tsx`)

**File:** `components/mockups/MockupOutputGrid.tsx`

### Steps

- [ ] Create the output grid component. Shows composited mockup outputs with signed URL images, status badges, and download links.

```typescript
// components/mockups/MockupOutputGrid.tsx
'use client'
import Image from 'next/image'
import { CheckCircle2, XCircle, Loader2, Download } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { MockupGenerationJob } from '@/types'
import type { MockupOutputWithUrl } from '@/app/api/projects/[id]/mockup-outputs/route'

interface MockupOutputGridProps {
  job: MockupGenerationJob | null
  outputs: MockupOutputWithUrl[]
}

export function MockupOutputGrid({ job, outputs }: MockupOutputGridProps) {
  if (!job) return null

  const successCount = outputs.filter((o) => o.status === 'success').length
  const failCount = outputs.filter((o) => o.status === 'failed').length
  const processingCount = outputs.filter((o) => o.status === 'processing').length

  return (
    <div className="space-y-4">
      {/* Status summary */}
      <div className="flex items-center gap-4 text-sm text-gray-600">
        {processingCount > 0 && (
          <span className="flex items-center gap-1">
            <Loader2 className="h-4 w-4 animate-spin text-blue-500" />
            {processingCount} processing
          </span>
        )}
        {successCount > 0 && (
          <span className="flex items-center gap-1 text-green-600">
            <CheckCircle2 className="h-4 w-4" />
            {successCount} ready
          </span>
        )}
        {failCount > 0 && (
          <span className="flex items-center gap-1 text-red-600">
            <XCircle className="h-4 w-4" />
            {failCount} failed
          </span>
        )}
      </div>

      {/* Output grid */}
      {outputs.length > 0 && (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {outputs.map((output) => (
            <OutputCard key={output.id} output={output} />
          ))}
        </div>
      )}
    </div>
  )
}

function OutputCard({ output }: { output: MockupOutputWithUrl }) {
  const isSuccess = output.status === 'success'
  const isFailed = output.status === 'failed'
  const isProcessing = output.status === 'processing'

  return (
    <div className="group relative flex flex-col overflow-hidden rounded-xl border bg-white shadow-sm">
      {/* Image area */}
      <div className="relative h-40 bg-gray-100">
        {isSuccess && output.signedUrl ? (
          <>
            <Image
              src={output.signedUrl}
              alt="Mockup output"
              fill
              sizes="(max-width: 768px) 50vw, 25vw"
              className="object-contain"
              unoptimized
            />
            {/* Download overlay */}
            <a
              href={output.signedUrl}
              download
              target="_blank"
              rel="noopener noreferrer"
              className="absolute inset-0 flex items-center justify-center bg-black/40 opacity-0 transition-opacity group-hover:opacity-100"
              aria-label="Download output"
            >
              <Button
                variant="secondary"
                size="sm"
                className="pointer-events-none gap-1"
                tabIndex={-1}
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </Button>
            </a>
          </>
        ) : isProcessing ? (
          <div className="flex h-full items-center justify-center">
            <Loader2 className="h-6 w-6 animate-spin text-blue-400" />
          </div>
        ) : (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-3">
            <XCircle className="h-6 w-6 text-red-400" />
            {output.error_message && (
              <p className="text-center text-xs text-red-500 line-clamp-3">
                {output.error_message}
              </p>
            )}
          </div>
        )}
      </div>

      {/* Status bar */}
      <div className="px-2 py-1.5">
        <span
          className={`text-xs font-medium ${
            isSuccess
              ? 'text-green-600'
              : isFailed
              ? 'text-red-500'
              : 'text-blue-500'
          }`}
        >
          {isSuccess ? 'Ready' : isFailed ? 'Failed' : 'Processing…'}
        </span>
      </div>
    </div>
  )
}
```

---

## Task 13 — Mockups page (`app/(dashboard)/projects/[id]/mockups/page.tsx`)

**File:** `app/(dashboard)/projects/[id]/mockups/page.tsx`

### Steps

- [ ] Create the full mockups page. Includes upload zone, generated PNG reference selector, mockup card grid, placement editor modal, generate button, and output grid.

```typescript
// app/(dashboard)/projects/[id]/mockups/page.tsx
'use client'
import { useState, useCallback, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import {
  ArrowLeft,
  Loader2,
  Wand2,
  ImageIcon,
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MockupUploadZone } from '@/components/mockups/MockupUploadZone'
import { MockupCard } from '@/components/mockups/MockupCard'
import { PlacementEditor } from '@/components/mockups/PlacementEditor'
import { MockupOutputGrid } from '@/components/mockups/MockupOutputGrid'
import { useMockups } from '@/hooks/useMockups'
import { useMockupJob } from '@/hooks/useMockupJob'
import type { GeneratedPng } from '@/types'
import type { MockupWithMeta } from '@/hooks/useMockups'

export default function MockupsPage() {
  const { id: projectId } = useParams<{ id: string }>()
  const router = useRouter()

  // ── Mockups list ───────────────────────────────────────────────────────────
  const { mockups, loading: mockupsLoading, error: mockupsError, refresh: refreshMockups } =
    useMockups(projectId)

  // ── Generated PNGs (reference selector) ───────────────────────────────────
  const [generatedPngs, setGeneratedPngs] = useState<GeneratedPng[]>([])
  const [selectedPng, setSelectedPng] = useState<GeneratedPng | null>(null)

  useEffect(() => {
    async function fetchPngs() {
      try {
        const res = await fetch(`/api/projects/${projectId}/generated-pngs`)
        if (!res.ok) return
        const data: { pngs: GeneratedPng[] } = await res.json()
        const successPngs = data.pngs.filter((p) => p.status === 'success' && p.output_url)
        setGeneratedPngs(successPngs)
        if (successPngs.length > 0) setSelectedPng(successPngs[0])
      } catch {
        // Non-fatal — page is still usable without generated PNGs
      }
    }
    void fetchPngs()
  }, [projectId])

  // ── Placement editor ───────────────────────────────────────────────────────
  const [editingMockup, setEditingMockup] = useState<MockupWithMeta | null>(null)

  const handleEditorSaved = useCallback(async () => {
    setEditingMockup(null)
    await refreshMockups()
  }, [refreshMockups])

  // ── Generate button ────────────────────────────────────────────────────────
  const [generating, setGenerating] = useState(false)
  const [pollActive, setPollActive] = useState(false)

  const { job, outputs, polling, error: pollError, refresh: refreshJob } = useMockupJob(
    projectId,
    pollActive
  )

  useEffect(() => {
    if (
      job &&
      (job.status === 'completed' || job.status === 'failed' || job.status === 'partial_failed')
    ) {
      setGenerating(false)
      setPollActive(false)
      if (job.status === 'completed') {
        toast.success('Mockup generation complete!')
      } else if (job.status === 'partial_failed') {
        toast.warning(`Generation finished with some failures: ${job.error_message}`)
      } else {
        toast.error(`Generation failed: ${job.error_message ?? 'Unknown error'}`)
      }
    }
  }, [job])

  const handleGenerate = useCallback(async () => {
    if (mockups.length === 0) {
      toast.error('Upload at least one mockup first')
      return
    }

    const unplaced = mockups.filter((m) => !m.placement?.is_saved)
    if (unplaced.length === mockups.length) {
      toast.error('Save a placement for at least one mockup before generating')
      return
    }

    if (generatedPngs.length === 0) {
      toast.error('No generated PNGs found — generate PNGs in the previous step first')
      return
    }

    setGenerating(true)
    setPollActive(false)

    try {
      const res = await fetch('/api/mockups/generate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ project_id: projectId }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const message = typeof data.error === 'string' ? data.error : 'Failed to start generation'
        toast.error(message)
        setGenerating(false)
        return
      }

      await refreshJob()
      setPollActive(true)
    } catch {
      toast.error('Network error — could not start generation')
      setGenerating(false)
    }
  }, [mockups, generatedPngs.length, projectId, refreshJob])

  const showProgress =
    generating || polling || (job && job.status !== 'queued' && outputs.length > 0)

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <div className="space-y-8 pb-16">
      {/* Back nav */}
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push(`/projects/${projectId}/generation`)}
          className="gap-1 text-gray-600"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to generation
        </Button>
      </div>

      <h1 className="text-2xl font-bold text-gray-900">Mockups</h1>

      {/* ── Upload zone ─────────────────────────────────────────────────────── */}
      <section className="space-y-3">
        <h2 className="text-base font-semibold text-gray-800">Upload mockup images</h2>
        <MockupUploadZone
          projectId={projectId}
          onUploaded={refreshMockups}
          disabled={generating || polling}
        />
      </section>

      {/* ── Reference design selector ────────────────────────────────────────── */}
      {generatedPngs.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-gray-800">
            Reference design for placement editor
          </h2>
          <div className="flex flex-wrap gap-2">
            {generatedPngs.map((png) => (
              <button
                key={png.id}
                onClick={() => setSelectedPng(png)}
                className={`h-14 w-14 overflow-hidden rounded-lg border-2 transition-all ${
                  selectedPng?.id === png.id
                    ? 'border-blue-500 ring-2 ring-blue-300'
                    : 'border-gray-200 hover:border-gray-400'
                }`}
                aria-label={`Select design ${png.id}`}
              >
                {png.output_url && (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={png.output_url}
                    alt=""
                    className="h-full w-full object-contain"
                  />
                )}
              </button>
            ))}
          </div>
          {!selectedPng && (
            <p className="text-xs text-gray-500">Select a generated PNG to use as the placement reference.</p>
          )}
        </section>
      )}

      {generatedPngs.length === 0 && (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <ImageIcon className="h-4 w-4 shrink-0" />
          No generated PNGs found. Go back to the generation step and generate PNGs first.
        </div>
      )}

      {/* ── Placement editor modal ────────────────────────────────────────────── */}
      {editingMockup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-3xl rounded-2xl bg-white p-6 shadow-2xl">
            <PlacementEditor
              mockup={editingMockup}
              referenceDesign={selectedPng}
              onSaved={handleEditorSaved}
              onClose={() => setEditingMockup(null)}
            />
          </div>
        </div>
      )}

      {/* ── Mockup cards ─────────────────────────────────────────────────────── */}
      {mockupsLoading ? (
        <div className="flex items-center gap-2 text-gray-500">
          <Loader2 className="h-4 w-4 animate-spin" />
          Loading mockups…
        </div>
      ) : mockupsError ? (
        <p className="text-sm text-red-600" role="alert">
          {mockupsError}
        </p>
      ) : mockups.length > 0 ? (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-gray-800">
            Your mockups ({mockups.length})
          </h2>
          <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
            {mockups.map((mockup) => (
              <MockupCard
                key={mockup.id}
                mockup={mockup}
                isSelected={editingMockup?.id === mockup.id}
                onEditPlacement={setEditingMockup}
              />
            ))}
          </div>
        </section>
      ) : null}

      {/* ── Generate button ───────────────────────────────────────────────────── */}
      {mockups.length > 0 && (
        <div className="flex items-center gap-4">
          <Button
            size="lg"
            onClick={handleGenerate}
            disabled={generating || polling || mockups.length === 0}
            className="gap-2"
          >
            {generating || polling ? (
              <Loader2 className="h-5 w-5 animate-spin" />
            ) : (
              <Wand2 className="h-5 w-5" />
            )}
            {generating && !polling
              ? 'Starting…'
              : polling
              ? 'Generating…'
              : 'Generate mockup outputs'}
          </Button>

          {mockups.filter((m) => !m.placement?.is_saved).length > 0 && (
            <p className="text-xs text-amber-700">
              {mockups.filter((m) => !m.placement?.is_saved).length} mockup(s) have no saved
              placement and will be skipped.
            </p>
          )}
        </div>
      )}

      {/* ── Poll error ────────────────────────────────────────────────────────── */}
      {pollError && (
        <p className="text-sm text-red-600" role="alert">
          {pollError}
        </p>
      )}

      {/* ── Progress indicator ────────────────────────────────────────────────── */}
      {(generating || polling) && (
        <div className="flex items-center gap-3 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3">
          <Loader2 className="h-5 w-5 animate-spin text-blue-600 shrink-0" />
          <div>
            <p className="text-sm font-medium text-blue-800">
              {generating && !polling ? 'Starting generation…' : 'Compositing mockups…'}
            </p>
            {outputs.length > 0 && (
              <p className="mt-0.5 text-xs text-blue-600">
                {outputs.filter((o) => o.status === 'success').length} of {outputs.length} ready
              </p>
            )}
          </div>
        </div>
      )}

      {/* ── Output grid ───────────────────────────────────────────────────────── */}
      {showProgress && (
        <section className="space-y-3">
          <h2 className="text-base font-semibold text-gray-800">Mockup outputs</h2>
          <MockupOutputGrid job={job} outputs={outputs} />
        </section>
      )}
    </div>
  )
}
```

---

## Task 14 — Add "Continue to Mockups" button to generation page

**File:** `app/(dashboard)/projects/[id]/generation/page.tsx`

### Steps

- [ ] In the results area of the generation page, add a "Continue to Mockups" button that navigates to `/projects/${projectId}/mockups`. Add it after the `GeneratedPngGrid` when the job has completed and there are successful PNGs.

Find this block near the bottom of the return statement:

```typescript
      {showProgress && <GeneratedPngGrid pngs={pngs} job={job} />}
```

Replace it with:

```typescript
      {showProgress && <GeneratedPngGrid pngs={pngs} job={job} />}

      {job &&
        (job.status === 'completed' || job.status === 'partial_failed') &&
        pngs.some((p) => p.status === 'success') && (
          <div className="flex items-center gap-3 rounded-lg border border-green-200 bg-green-50 px-4 py-3">
            <div className="flex-1">
              <p className="text-sm font-medium text-green-800">
                PNGs ready — place them on your mockups next.
              </p>
            </div>
            <Button
              onClick={() => router.push(`/projects/${projectId}/mockups`)}
              className="shrink-0 gap-2"
            >
              Continue to Mockups
            </Button>
          </div>
        )}
```

The `router` and `projectId` are already available in this component. No additional imports are needed — `Button` is already imported.

---

## Implementation order checklist

```
- [ ] Task 1  — Install fabric + confirm Supabase Storage buckets exist
- [ ] Task 2  — lib/storage/mockups.ts
- [ ] Task 3  — lib/db/mockups.ts
- [ ] Task 4  — app/api/mockups/upload/route.ts
- [ ] Task 5  — app/api/mockups/save-placement/route.ts
- [ ] Task 6  — app/api/projects/[id]/mockups/route.ts + app/api/mockups/[id]/signed-url/route.ts
- [ ] Task 7  — app/api/mockups/generate/route.ts + app/api/jobs/run/mockup-generation/[id]/route.ts
- [ ] Task 8  — app/api/projects/[id]/mockup-outputs/route.ts
- [ ] Task 9  — hooks/useMockups.ts + hooks/useMockupJob.ts
- [ ] Task 10 — components/mockups/MockupUploadZone.tsx + components/mockups/MockupCard.tsx
- [ ] Task 11 — components/mockups/PlacementEditor.tsx
- [ ] Task 12 — components/mockups/MockupOutputGrid.tsx
- [ ] Task 13 — app/(dashboard)/projects/[id]/mockups/page.tsx
- [ ] Task 14 — Modify app/(dashboard)/projects/[id]/generation/page.tsx
```

---

## Environment variables

No new environment variables required for Phase 3. The following already exist and are reused:

| Variable | Used by |
|----------|---------|
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase Storage client |
| `SUPABASE_SERVICE_ROLE_KEY` | `createServiceClient()` — storage uploads, DB runner ops |
| `INTERNAL_SECRET` | Internal job runner authentication |
