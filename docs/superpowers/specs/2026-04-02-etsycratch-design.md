# ETSYcratch — Design Spec

**Date:** 2026-04-02
**Status:** Approved

---

## 1. Product Goal

ETSYcratch is a pipeline-based SaaS for Etsy sellers:

**Import designs → Normalize PNGs → Apply to mockups → Generate AI listings**

Built as a clean MVP. Simple, secure, modular, scalable enough for later extension.

---

## 2. Architecture

### Overview

Next.js 14 (App Router) SaaS. Each pipeline stage persists state to Supabase. Heavy operations run asynchronously via job tables — HTTP requests return immediately with a job ID, processing happens after response via `waitUntil` + fire-and-forget internal fetch to `/api/jobs/run/[type]/[id]`. Frontend polls job status every 3 seconds.

### Async Job Pattern

```
POST /api/designs/generate-pngs
  → validate input
  → verify auth + ownership
  → insert design_generation_job { status: 'queued' }
  → respond 202 { jobId }
  → waitUntil: fetch('/api/jobs/run/design-generation/:id', { method: 'POST' })

GET /api/projects/:id/generated-pngs  ← frontend polls every 3s
```

This pattern applies to all three job types: design generation, mockup generation, listing generation.

---

## 3. Tech Stack

| Layer | Technology |
|---|---|
| Framework | Next.js 14 (App Router) |
| Language | TypeScript (strict) |
| Styling | Tailwind CSS + shadcn/ui |
| Placement editor | Fabric.js |
| Tables | @tanstack/react-table |
| File uploads | react-dropzone |
| Forms | react-hook-form + zod |
| Auth | Supabase Auth (email + password) |
| Database | Supabase (PostgreSQL + RLS) |
| Design storage | Cloudinary |
| Mockup storage | Supabase Storage (private) |
| Image composition | Sharp (server-side) |
| Excel parsing | xlsx |
| AI listings | OpenAI API (vision) |
| Async jobs | waitUntil (@vercel/functions) |

---

## 4. Pipeline Stages

### Stage 1 — Import

**Flow A: Excel**
- User uploads `.xlsx` file
- Parsed in-memory with `xlsx` (not stored)
- URLs extracted, images fetched concurrently with SSRF protection
- Results saved as `design` records (status: loaded / failed)
- Table shows row number, URL, thumbnail, status
- User selects designs with checkboxes → Continue

**Flow B: PNG Upload**
- Single PNG via drag-and-drop
- Validated (extension + MIME + size ≤ 10MB)
- Uploaded to Cloudinary, saved as `design` record
- User previews → Continue

Both flows converge at multi-select → generation step.

### Stage 2 — PNG Generation

- User sets global options: size (512/1024/2048), background (transparent/white), padding (0–20%)
- POST creates `design_generation_job`, returns immediately
- Job runner: fetches each selected design from Cloudinary, processes with Sharp (resize, pad, background), uploads normalized PNG back to Cloudinary, saves `generated_png` records
- Frontend polls until job status = completed
- User downloads individual PNGs or all as ZIP

### Stage 3 — Mockup Composition

- User uploads mockup images → Supabase Storage (private bucket)
- Per-mockup Fabric.js editor: user selects reference design, drags/scales overlay, saves placement (x, y, scale) per mockup
- Placement is per-mockup, not global
- POST creates `mockup_generation_job`, returns immediately
- Job runner: for each mockup × each generated design, Sharp composites design onto mockup using saved placement, result uploaded to Supabase Storage
- Frontend polls until complete

### Stage 4 — AI Listing Generation

- User enters a text prompt
- POST creates `listing_job`, returns immediately
- Job runner: for each `mockup_output`, fetches image via signed URL, sends image + prompt to OpenAI (vision model), receives structured title/description/tags, saves `listing` record
- Frontend polls until complete
- Output cards with copy buttons per field

---

## 5. Data Model

```sql
users
  id, email, created_at

projects
  id, user_id, name, source_type (excel|png),
  status (draft|processing|ready|failed|completed),
  created_at, updated_at

designs
  id, project_id, source_type (excel|png),
  original_url, cloudinary_public_id, preview_url,
  status (pending|loaded|failed|selected|generated),
  is_selected, error_message, created_at

design_generation_jobs
  id, project_id, size, background, padding,
  status (queued|processing|completed|failed|partial_failed),
  error_message, created_at, updated_at

generated_pngs
  id, project_id, design_id, output_url,
  width, height, background, padding,
  status (processing|success|failed),
  error_message, created_at

mockups
  id, project_id, storage_path, preview_url,
  status (uploaded|ready|failed), created_at

mockup_placements
  id, project_id, mockup_id, reference_design_id,
  x, y, scale, rotation (nullable), is_saved,
  created_at, updated_at

mockup_generation_jobs
  id, project_id,
  status (queued|processing|completed|failed|partial_failed),
  error_message, created_at, updated_at

mockup_outputs
  id, project_id, mockup_id, design_id, output_url,
  status (processing|success|failed),
  error_message, created_at

listing_jobs
  id, project_id, prompt,
  status (queued|processing|completed|failed|partial_failed),
  error_message, created_at, updated_at

listings
  id, project_id, mockup_output_id, prompt,
  title, description, tags_json,
  status (success|failed),
  error_message, created_at, updated_at
```

**Storage rules:**
- Cloudinary: `designs.cloudinary_public_id`, `designs.preview_url`, `generated_pngs.output_url`
- Supabase Storage (private): `mockups.storage_path`, `mockup_outputs.output_url`
- Signed URLs generated server-side for all Supabase Storage access

---

## 6. Security

### Authentication
- Supabase Auth (email + password only for MVP)
- All route handlers call `supabase.auth.getUser()` — unauthenticated requests rejected immediately

### Row Level Security
- RLS enabled on all tables
- Policies: `auth.uid() = user_id` or via `project_id → projects.user_id`
- Users can only read/write their own records

### Storage
- All Supabase buckets: private
- Files accessed via server-generated signed URLs (60-minute expiry)
- Route handlers verify project ownership before issuing signed URLs

### API
- Every mutation: auth check → ownership check → Zod validation → process
- Secrets in environment variables only (never in client code):
  - `SUPABASE_SERVICE_ROLE_KEY`
  - `CLOUDINARY_API_SECRET`
  - `OPENAI_API_KEY`

### File Uploads
- Validate: file extension, MIME type, file size (images ≤ 10MB, Excel ≤ 5MB)
- Excel row limit: 500 rows max
- Image type verified via magic bytes server-side

### SSRF Protection (Excel URL fetching)
- Allow only `http` / `https`
- Block: `localhost`, `127.0.0.1`, `0.0.0.0`, all RFC-1918 private ranges (10.x, 172.16–31.x, 192.168.x)
- Timeout: 5 seconds
- Max redirects: 3
- Max response size: 10MB

### Rate Limiting
- Applied to: upload endpoints, generation endpoints, listing generation
- Per-user per-minute counters (Supabase-backed for MVP)

---

## 7. Project Structure

```
/app
  /(auth)
    /login
    /register
  /(dashboard)
    /projects
    /projects/[id]/designs
    /projects/[id]/generation
    /projects/[id]/mockups
    /projects/[id]/listings
  /api
    /excel/upload
    /designs/upload-png
    /designs/generate-pngs
    /mockups/upload
    /mockups/save-placement
    /mockups/generate
    /listings/generate
    /jobs/run/[type]/[id]
    /projects/[id]/designs
    /projects/[id]/generated-pngs
    /projects/[id]/mockups
    /projects/[id]/mockup-outputs
    /projects/[id]/listings

/components
  /ui                  → shadcn primitives
  /designs             → import table, preview cards, selection
  /mockups             → Fabric.js editor, placement controls
  /listings            → output cards, copy actions

/lib
  /auth                → session helpers, getUser wrapper
  /db                  → Supabase query helpers per domain
  /cloudinary          → upload, transform, signed URLs
  /storage             → Supabase Storage helpers, signed URLs
  /jobs                → job creation + runner logic per type
  /ai                  → OpenAI vision listing generation
  /validation          → Zod schemas
  /ssrf                → URL safety checks

/types                 → shared TypeScript interfaces
/hooks                 → usePolling, useUpload, useDesigns, etc.
```

---

## 8. Build Phases

| Phase | Scope |
|---|---|
| 1 | Auth, project creation, Excel import, PNG upload, design selection |
| 2 | PNG generation pipeline, Cloudinary integration, job polling |
| 3 | Mockup upload, Fabric.js placement editor, Sharp composition |
| 4 | AI listing generation, OpenAI vision integration |
| 5 | Validation hardening, rate limiting, error states, polish |

---

## 9. Out of Scope for MVP

- Subscriptions / billing
- Team / organization model
- Advanced editor tooling (smart objects, masking, auto-placement)
- Marketplace publishing
- Multi-language SEO
- Full analytics dashboard
- Automated workflow builder
