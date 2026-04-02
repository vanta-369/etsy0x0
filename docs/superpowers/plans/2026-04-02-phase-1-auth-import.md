# ETSYcratch Phase 1 — Auth, Projects, Import Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Working Next.js app with Supabase auth, project creation, Excel import pipeline, PNG upload, design selection, and multi-select continue flow.

**Architecture:** Next.js 14 App Router, TypeScript strict mode, Supabase for auth + DB, Cloudinary for design image storage, Zod for all validation, RLS on all tables.

**Tech Stack:** Next.js 14, TypeScript, Tailwind CSS, shadcn/ui, Supabase JS client, Cloudinary SDK, xlsx, react-dropzone, @tanstack/react-table, react-hook-form, zod

---

## File Map

**Created:**
- `package.json` — dependencies
- `.env.local` — environment variable template (values left blank)
- `lib/supabase/server.ts` — server-side Supabase client
- `lib/supabase/client.ts` — browser-side Supabase client
- `lib/auth/get-user.ts` — server auth helper
- `lib/validation/schemas.ts` — shared Zod schemas
- `lib/ssrf/check-url.ts` — SSRF protection
- `lib/cloudinary/upload.ts` — Cloudinary upload helpers
- `lib/db/projects.ts` — project DB queries
- `lib/db/designs.ts` — design DB queries
- `types/index.ts` — shared TypeScript types
- `middleware.ts` — auth redirect middleware
- `app/(auth)/login/page.tsx` — login page
- `app/(auth)/register/page.tsx` — register page
- `app/(dashboard)/projects/page.tsx` — project list
- `app/(dashboard)/projects/new/page.tsx` — create project
- `app/(dashboard)/projects/[id]/designs/page.tsx` — import page
- `app/api/projects/route.ts` — POST create project, GET list projects
- `app/api/projects/[id]/route.ts` — GET single project
- `app/api/projects/[id]/designs/route.ts` — GET designs for project
- `app/api/excel/upload/route.ts` — POST parse Excel + fetch images
- `app/api/designs/upload-png/route.ts` — POST upload PNG
- `app/api/designs/select/route.ts` — POST update is_selected
- `components/designs/DesignTable.tsx` — @tanstack/react-table design list
- `components/designs/DesignPreviewCard.tsx` — design thumbnail card
- `components/designs/SelectionBar.tsx` — selected count + continue button
- `components/ui/` — shadcn components (button, input, card, table, badge, toast)
- `hooks/useDesigns.ts` — fetch + poll designs for a project
- `supabase/migrations/001_initial_schema.sql` — full DB schema + RLS

**Modified:** none (greenfield)

---

### Task 1: Project Initialization

**Files:**
- Create: `package.json`
- Create: `.env.local`
- Create: `tsconfig.json`
- Create: `tailwind.config.ts`
- Create: `next.config.ts`

- [ ] **Step 1: Initialize Next.js project**

```bash
npx create-next-app@latest . \
  --typescript \
  --tailwind \
  --eslint \
  --app \
  --src-dir=false \
  --import-alias="@/*"
```

- [ ] **Step 2: Install dependencies**

```bash
npm install \
  @supabase/supabase-js \
  @supabase/ssr \
  cloudinary \
  xlsx \
  react-dropzone \
  @tanstack/react-table \
  react-hook-form \
  @hookform/resolvers \
  zod \
  sharp \
  @vercel/functions \
  openai \
  jszip \
  file-type
```

```bash
npm install -D \
  @types/node \
  supabase
```

- [ ] **Step 3: Install shadcn/ui**

```bash
npx shadcn@latest init
```

Select: Default style, Slate base color, CSS variables yes.

- [ ] **Step 4: Add shadcn components**

```bash
npx shadcn@latest add button input card table badge toast label textarea select checkbox
```

- [ ] **Step 5: Create `.env.local`**

```bash
# .env.local — fill in real values before running
NEXT_PUBLIC_SUPABASE_URL=
NEXT_PUBLIC_SUPABASE_ANON_KEY=
SUPABASE_SERVICE_ROLE_KEY=
NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
OPENAI_API_KEY=
```

- [ ] **Step 6: Commit**

```bash
git init
git add .
git commit -m "chore: initialize Next.js project with dependencies"
```

---

### Task 2: Supabase Database Schema + RLS

**Files:**
- Create: `supabase/migrations/001_initial_schema.sql`

- [ ] **Step 1: Write migration**

```sql
-- supabase/migrations/001_initial_schema.sql

create extension if not exists "uuid-ossp";

-- projects
create table projects (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid references auth.users(id) on delete cascade not null,
  name text not null,
  source_type text not null check (source_type in ('excel', 'png')),
  status text not null default 'draft' check (status in ('draft','processing','ready','failed','completed')),
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table projects enable row level security;
create policy "projects: owner only" on projects
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- designs
create table designs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  source_type text not null check (source_type in ('excel', 'png')),
  original_url text,
  cloudinary_public_id text,
  preview_url text,
  status text not null default 'pending' check (status in ('pending','loaded','failed','selected','generated')),
  is_selected boolean default false,
  error_message text,
  created_at timestamptz default now()
);
alter table designs enable row level security;
create policy "designs: owner via project" on designs
  using (exists (select 1 from projects where projects.id = designs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = designs.project_id and projects.user_id = auth.uid()));

-- design_generation_jobs
create table design_generation_jobs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  size integer not null check (size in (512, 1024, 2048)),
  background text not null check (background in ('transparent', 'white')),
  padding integer not null default 0 check (padding >= 0 and padding <= 20),
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','partial_failed')),
  error_message text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table design_generation_jobs enable row level security;
create policy "design_generation_jobs: owner via project" on design_generation_jobs
  using (exists (select 1 from projects where projects.id = design_generation_jobs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = design_generation_jobs.project_id and projects.user_id = auth.uid()));

-- generated_pngs
create table generated_pngs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  design_id uuid references designs(id) on delete cascade not null,
  output_url text,
  width integer,
  height integer,
  background text,
  padding integer,
  status text not null default 'processing' check (status in ('processing','success','failed')),
  error_message text,
  created_at timestamptz default now()
);
alter table generated_pngs enable row level security;
create policy "generated_pngs: owner via project" on generated_pngs
  using (exists (select 1 from projects where projects.id = generated_pngs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = generated_pngs.project_id and projects.user_id = auth.uid()));

-- mockups
create table mockups (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  storage_path text not null,
  preview_url text,
  status text not null default 'uploaded' check (status in ('uploaded','ready','failed')),
  created_at timestamptz default now()
);
alter table mockups enable row level security;
create policy "mockups: owner via project" on mockups
  using (exists (select 1 from projects where projects.id = mockups.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockups.project_id and projects.user_id = auth.uid()));

-- mockup_placements
create table mockup_placements (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  mockup_id uuid references mockups(id) on delete cascade not null,
  reference_design_id uuid references generated_pngs(id) on delete set null,
  x numeric not null default 0,
  y numeric not null default 0,
  scale numeric not null default 1,
  rotation numeric,
  is_saved boolean default false,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table mockup_placements enable row level security;
create policy "mockup_placements: owner via project" on mockup_placements
  using (exists (select 1 from projects where projects.id = mockup_placements.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockup_placements.project_id and projects.user_id = auth.uid()));

-- mockup_generation_jobs
create table mockup_generation_jobs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','partial_failed')),
  error_message text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table mockup_generation_jobs enable row level security;
create policy "mockup_generation_jobs: owner via project" on mockup_generation_jobs
  using (exists (select 1 from projects where projects.id = mockup_generation_jobs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockup_generation_jobs.project_id and projects.user_id = auth.uid()));

-- mockup_outputs
create table mockup_outputs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  mockup_id uuid references mockups(id) on delete cascade not null,
  design_id uuid references generated_pngs(id) on delete cascade not null,
  output_url text,
  status text not null default 'processing' check (status in ('processing','success','failed')),
  error_message text,
  created_at timestamptz default now()
);
alter table mockup_outputs enable row level security;
create policy "mockup_outputs: owner via project" on mockup_outputs
  using (exists (select 1 from projects where projects.id = mockup_outputs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = mockup_outputs.project_id and projects.user_id = auth.uid()));

-- listing_jobs
create table listing_jobs (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  prompt text not null,
  status text not null default 'queued' check (status in ('queued','processing','completed','failed','partial_failed')),
  error_message text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table listing_jobs enable row level security;
create policy "listing_jobs: owner via project" on listing_jobs
  using (exists (select 1 from projects where projects.id = listing_jobs.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = listing_jobs.project_id and projects.user_id = auth.uid()));

-- listings
create table listings (
  id uuid primary key default uuid_generate_v4(),
  project_id uuid references projects(id) on delete cascade not null,
  mockup_output_id uuid references mockup_outputs(id) on delete cascade not null,
  prompt text not null,
  title text,
  description text,
  tags_json jsonb,
  status text not null default 'success' check (status in ('success','failed')),
  error_message text,
  created_at timestamptz default now(),
  updated_at timestamptz default now()
);
alter table listings enable row level security;
create policy "listings: owner via project" on listings
  using (exists (select 1 from projects where projects.id = listings.project_id and projects.user_id = auth.uid()))
  with check (exists (select 1 from projects where projects.id = listings.project_id and projects.user_id = auth.uid()));
```

- [ ] **Step 2: Apply migration**

```bash
npx supabase db push
```

Expected: all tables created, RLS enabled on each.

- [ ] **Step 3: Commit**

```bash
git add supabase/migrations/001_initial_schema.sql
git commit -m "feat: add initial database schema with RLS"
```

---

### Task 3: Supabase Clients + Auth Helpers

**Files:**
- Create: `lib/supabase/server.ts`
- Create: `lib/supabase/client.ts`
- Create: `lib/auth/get-user.ts`
- Create: `middleware.ts`

- [ ] **Step 1: Write failing test**

```typescript
// lib/auth/__tests__/get-user.test.ts
import { describe, it, expect, vi } from 'vitest'

describe('getAuthUser', () => {
  it('throws when no session', async () => {
    vi.mock('@/lib/supabase/server', () => ({
      createServerClient: () => ({
        auth: {
          getUser: async () => ({ data: { user: null }, error: null }),
        },
      }),
    }))
    const { getAuthUser } = await import('@/lib/auth/get-user')
    await expect(getAuthUser()).rejects.toThrow('Unauthorized')
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run lib/auth/__tests__/get-user.test.ts
```

Expected: FAIL — `getAuthUser` not defined.

- [ ] **Step 3: Write server Supabase client**

```typescript
// lib/supabase/server.ts
import { createServerClient as _createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'

export function createServerClient() {
  const cookieStore = cookies()
  return _createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return cookieStore.getAll() },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            )
          } catch {}
        },
      },
    }
  )
}

export function createServiceClient() {
  return _createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.SUPABASE_SERVICE_ROLE_KEY!,
    { cookies: { getAll: () => [], setAll: () => {} } }
  )
}
```

- [ ] **Step 4: Write browser Supabase client**

```typescript
// lib/supabase/client.ts
import { createBrowserClient } from '@supabase/ssr'

export function createClient() {
  return createBrowserClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
}
```

- [ ] **Step 5: Write auth helper**

```typescript
// lib/auth/get-user.ts
import { createServerClient } from '@/lib/supabase/server'
import type { User } from '@supabase/supabase-js'

export async function getAuthUser(): Promise<User> {
  const supabase = createServerClient()
  const { data: { user }, error } = await supabase.auth.getUser()
  if (error || !user) throw new Error('Unauthorized')
  return user
}
```

- [ ] **Step 6: Write middleware**

```typescript
// middleware.ts
import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function middleware(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() { return request.cookies.getAll() },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        },
      },
    }
  )

  const { data: { user } } = await supabase.auth.getUser()
  const { pathname } = request.nextUrl

  const isAuthRoute = pathname.startsWith('/login') || pathname.startsWith('/register')
  const isDashboardRoute = pathname.startsWith('/projects') || pathname.startsWith('/api/projects')

  if (!user && isDashboardRoute) {
    return NextResponse.redirect(new URL('/login', request.url))
  }
  if (user && isAuthRoute) {
    return NextResponse.redirect(new URL('/projects', request.url))
  }

  return supabaseResponse
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
}
```

- [ ] **Step 7: Run test to verify it passes**

```bash
npx vitest run lib/auth/__tests__/get-user.test.ts
```

Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add lib/supabase/ lib/auth/ middleware.ts
git commit -m "feat: add Supabase clients, auth helper, and middleware"
```

---

### Task 4: TypeScript Types

**Files:**
- Create: `types/index.ts`

- [ ] **Step 1: Write types**

```typescript
// types/index.ts

export type SourceType = 'excel' | 'png'
export type ProjectStatus = 'draft' | 'processing' | 'ready' | 'failed' | 'completed'
export type DesignStatus = 'pending' | 'loaded' | 'failed' | 'selected' | 'generated'
export type JobStatus = 'queued' | 'processing' | 'completed' | 'failed' | 'partial_failed'
export type GeneratedPngStatus = 'processing' | 'success' | 'failed'
export type MockupStatus = 'uploaded' | 'ready' | 'failed'
export type ListingStatus = 'success' | 'failed'

export interface Project {
  id: string
  user_id: string
  name: string
  source_type: SourceType
  status: ProjectStatus
  created_at: string
  updated_at: string
}

export interface Design {
  id: string
  project_id: string
  source_type: SourceType
  original_url: string | null
  cloudinary_public_id: string | null
  preview_url: string | null
  status: DesignStatus
  is_selected: boolean
  error_message: string | null
  created_at: string
}

export interface DesignGenerationJob {
  id: string
  project_id: string
  size: 512 | 1024 | 2048
  background: 'transparent' | 'white'
  padding: number
  status: JobStatus
  error_message: string | null
  created_at: string
  updated_at: string
}

export interface GeneratedPng {
  id: string
  project_id: string
  design_id: string
  output_url: string | null
  width: number | null
  height: number | null
  background: string | null
  padding: number | null
  status: GeneratedPngStatus
  error_message: string | null
  created_at: string
}

export interface Mockup {
  id: string
  project_id: string
  storage_path: string
  preview_url: string | null
  status: MockupStatus
  created_at: string
}

export interface MockupPlacement {
  id: string
  project_id: string
  mockup_id: string
  reference_design_id: string | null
  x: number
  y: number
  scale: number
  rotation: number | null
  is_saved: boolean
  created_at: string
  updated_at: string
}

export interface MockupGenerationJob {
  id: string
  project_id: string
  status: JobStatus
  error_message: string | null
  created_at: string
  updated_at: string
}

export interface MockupOutput {
  id: string
  project_id: string
  mockup_id: string
  design_id: string
  output_url: string | null
  status: GeneratedPngStatus
  error_message: string | null
  created_at: string
}

export interface ListingJob {
  id: string
  project_id: string
  prompt: string
  status: JobStatus
  error_message: string | null
  created_at: string
  updated_at: string
}

export interface Listing {
  id: string
  project_id: string
  mockup_output_id: string
  prompt: string
  title: string | null
  description: string | null
  tags_json: string[] | null
  status: ListingStatus
  error_message: string | null
  created_at: string
  updated_at: string
}
```

- [ ] **Step 2: Commit**

```bash
git add types/index.ts
git commit -m "feat: add shared TypeScript types"
```

---

### Task 5: Zod Validation Schemas

**Files:**
- Create: `lib/validation/schemas.ts`

- [ ] **Step 1: Write failing test**

```typescript
// lib/validation/__tests__/schemas.test.ts
import { describe, it, expect } from 'vitest'
import { CreateProjectSchema, GeneratePngsSchema } from '@/lib/validation/schemas'

describe('CreateProjectSchema', () => {
  it('accepts valid project', () => {
    const result = CreateProjectSchema.safeParse({ name: 'My Project', source_type: 'excel' })
    expect(result.success).toBe(true)
  })
  it('rejects empty name', () => {
    const result = CreateProjectSchema.safeParse({ name: '', source_type: 'excel' })
    expect(result.success).toBe(false)
  })
  it('rejects invalid source_type', () => {
    const result = CreateProjectSchema.safeParse({ name: 'Test', source_type: 'jpg' })
    expect(result.success).toBe(false)
  })
})

describe('GeneratePngsSchema', () => {
  it('accepts valid options', () => {
    const result = GeneratePngsSchema.safeParse({ project_id: 'uuid', size: 1024, background: 'white', padding: 10 })
    expect(result.success).toBe(true)
  })
  it('rejects padding > 20', () => {
    const result = GeneratePngsSchema.safeParse({ project_id: 'uuid', size: 1024, background: 'white', padding: 25 })
    expect(result.success).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run lib/validation/__tests__/schemas.test.ts
```

Expected: FAIL — schemas not defined.

- [ ] **Step 3: Write schemas**

```typescript
// lib/validation/schemas.ts
import { z } from 'zod'

export const CreateProjectSchema = z.object({
  name: z.string().min(1, 'Name is required').max(100),
  source_type: z.enum(['excel', 'png']),
})

export const GeneratePngsSchema = z.object({
  project_id: z.string().uuid(),
  size: z.union([z.literal(512), z.literal(1024), z.literal(2048)]),
  background: z.enum(['transparent', 'white']),
  padding: z.number().int().min(0).max(20),
})

export const SavePlacementSchema = z.object({
  project_id: z.string().uuid(),
  mockup_id: z.string().uuid(),
  reference_design_id: z.string().uuid(),
  x: z.number(),
  y: z.number(),
  scale: z.number().positive(),
  rotation: z.number().optional(),
})

export const GenerateListingsSchema = z.object({
  project_id: z.string().uuid(),
  prompt: z.string().min(1, 'Prompt is required').max(1000),
})

export const SelectDesignsSchema = z.object({
  project_id: z.string().uuid(),
  design_ids: z.array(z.string().uuid()).min(1),
  selected: z.boolean(),
})
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx vitest run lib/validation/__tests__/schemas.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/validation/
git commit -m "feat: add Zod validation schemas"
```

---

### Task 6: SSRF URL Safety Check

**Files:**
- Create: `lib/ssrf/check-url.ts`

- [ ] **Step 1: Write failing test**

```typescript
// lib/ssrf/__tests__/check-url.test.ts
import { describe, it, expect } from 'vitest'
import { isSafeUrl } from '@/lib/ssrf/check-url'

describe('isSafeUrl', () => {
  it('allows valid https URL', () => {
    expect(isSafeUrl('https://example.com/image.png')).toBe(true)
  })
  it('allows valid http URL', () => {
    expect(isSafeUrl('http://example.com/image.png')).toBe(true)
  })
  it('blocks localhost', () => {
    expect(isSafeUrl('http://localhost/image.png')).toBe(false)
  })
  it('blocks 127.0.0.1', () => {
    expect(isSafeUrl('http://127.0.0.1/image.png')).toBe(false)
  })
  it('blocks 192.168.x.x', () => {
    expect(isSafeUrl('http://192.168.1.1/image.png')).toBe(false)
  })
  it('blocks 10.x.x.x', () => {
    expect(isSafeUrl('http://10.0.0.1/image.png')).toBe(false)
  })
  it('blocks 172.16.x.x', () => {
    expect(isSafeUrl('http://172.16.0.1/image.png')).toBe(false)
  })
  it('blocks 0.0.0.0', () => {
    expect(isSafeUrl('http://0.0.0.0/image.png')).toBe(false)
  })
  it('blocks non-http schemes', () => {
    expect(isSafeUrl('ftp://example.com/image.png')).toBe(false)
  })
})
```

- [ ] **Step 2: Run test to verify it fails**

```bash
npx vitest run lib/ssrf/__tests__/check-url.test.ts
```

Expected: FAIL — `isSafeUrl` not defined.

- [ ] **Step 3: Implement SSRF check**

```typescript
// lib/ssrf/check-url.ts

const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^0\.0\.0\.0$/,
  /^10\.\d+\.\d+\.\d+$/,
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/,
  /^192\.168\.\d+\.\d+$/,
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
]

export function isSafeUrl(urlString: string): boolean {
  let url: URL
  try {
    url = new URL(urlString)
  } catch {
    return false
  }

  if (!['http:', 'https:'].includes(url.protocol)) return false

  const hostname = url.hostname
  for (const pattern of PRIVATE_IP_PATTERNS) {
    if (pattern.test(hostname)) return false
  }

  return true
}

export async function fetchSafe(
  urlString: string,
  maxBytes = 10 * 1024 * 1024
): Promise<ArrayBuffer> {
  if (!isSafeUrl(urlString)) {
    throw new Error(`Blocked URL: ${urlString}`)
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)

  try {
    const response = await fetch(urlString, {
      signal: controller.signal,
      redirect: 'follow',
    })

    if (!response.ok) {
      throw new Error(`Failed to fetch: ${response.status}`)
    }

    const contentLength = response.headers.get('content-length')
    if (contentLength && parseInt(contentLength) > maxBytes) {
      throw new Error('Response too large')
    }

    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > maxBytes) {
      throw new Error('Response too large')
    }

    return buffer
  } finally {
    clearTimeout(timeout)
  }
}
```

- [ ] **Step 4: Run test to verify it passes**

```bash
npx vitest run lib/ssrf/__tests__/check-url.test.ts
```

Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add lib/ssrf/
git commit -m "feat: add SSRF URL safety check with private IP blocking"
```

---

### Task 7: Cloudinary Upload Helper

**Files:**
- Create: `lib/cloudinary/upload.ts`

- [ ] **Step 1: Write implementation**

```typescript
// lib/cloudinary/upload.ts
import { v2 as cloudinary } from 'cloudinary'

cloudinary.config({
  cloud_name: process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME,
  api_key: process.env.CLOUDINARY_API_KEY,
  api_secret: process.env.CLOUDINARY_API_SECRET,
  secure: true,
})

export interface CloudinaryUploadResult {
  public_id: string
  secure_url: string
  width: number
  height: number
}

export async function uploadBuffer(
  buffer: Buffer,
  folder: string,
  publicId?: string
): Promise<CloudinaryUploadResult> {
  return new Promise((resolve, reject) => {
    const options: Record<string, unknown> = {
      folder,
      resource_type: 'image',
      format: 'png',
    }
    if (publicId) options.public_id = publicId

    cloudinary.uploader
      .upload_stream(options, (error, result) => {
        if (error || !result) return reject(error ?? new Error('Upload failed'))
        resolve({
          public_id: result.public_id,
          secure_url: result.secure_url,
          width: result.width,
          height: result.height,
        })
      })
      .end(buffer)
  })
}

export async function deleteByPublicId(publicId: string): Promise<void> {
  await cloudinary.uploader.destroy(publicId)
}
```

- [ ] **Step 2: Commit**

```bash
git add lib/cloudinary/
git commit -m "feat: add Cloudinary upload helper"
```

---

### Task 8: Project DB Queries

**Files:**
- Create: `lib/db/projects.ts`
- Create: `lib/db/designs.ts`

- [ ] **Step 1: Write project queries**

```typescript
// lib/db/projects.ts
import { createServerClient } from '@/lib/supabase/server'
import type { Project } from '@/types'

export async function getProjectsByUser(userId: string): Promise<Project[]> {
  const supabase = createServerClient()
  const { data, error } = await supabase
    .from('projects')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function getProjectById(id: string, userId: string): Promise<Project | null> {
  const supabase = createServerClient()
  const { data, error } = await supabase
    .from('projects')
    .select('*')
    .eq('id', id)
    .eq('user_id', userId)
    .single()
  if (error) return null
  return data
}

export async function createProject(
  userId: string,
  name: string,
  sourceType: 'excel' | 'png'
): Promise<Project> {
  const supabase = createServerClient()
  const { data, error } = await supabase
    .from('projects')
    .insert({ user_id: userId, name, source_type: sourceType, status: 'draft' })
    .select()
    .single()
  if (error) throw error
  return data
}
```

- [ ] **Step 2: Write design queries**

```typescript
// lib/db/designs.ts
import { createServerClient } from '@/lib/supabase/server'
import type { Design } from '@/types'

export async function getDesignsByProject(projectId: string): Promise<Design[]> {
  const supabase = createServerClient()
  const { data, error } = await supabase
    .from('designs')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data
}

export async function createDesign(design: Omit<Design, 'id' | 'created_at'>): Promise<Design> {
  const supabase = createServerClient()
  const { data, error } = await supabase
    .from('designs')
    .insert(design)
    .select()
    .single()
  if (error) throw error
  return data
}

export async function updateDesignSelection(
  projectId: string,
  designIds: string[],
  selected: boolean
): Promise<void> {
  const supabase = createServerClient()
  const { error } = await supabase
    .from('designs')
    .update({ is_selected: selected })
    .eq('project_id', projectId)
    .in('id', designIds)
  if (error) throw error
}

export async function verifyProjectOwnership(
  projectId: string,
  userId: string
): Promise<boolean> {
  const supabase = createServerClient()
  const { data } = await supabase
    .from('projects')
    .select('id')
    .eq('id', projectId)
    .eq('user_id', userId)
    .single()
  return !!data
}
```

- [ ] **Step 3: Commit**

```bash
git add lib/db/
git commit -m "feat: add project and design DB query helpers"
```

---

### Task 9: Auth Pages (Login + Register)

**Files:**
- Create: `app/(auth)/login/page.tsx`
- Create: `app/(auth)/register/page.tsx`
- Create: `app/(auth)/layout.tsx`

- [ ] **Step 1: Write auth layout**

```tsx
// app/(auth)/layout.tsx
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-50">
      <div className="w-full max-w-md">
        {children}
      </div>
    </div>
  )
}
```

- [ ] **Step 2: Write login page**

```tsx
// app/(auth)/login/page.tsx
'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Link from 'next/link'

export default function LoginPage() {
  const router = useRouter()
  const supabase = createClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error } = await supabase.auth.signInWithPassword({ email, password })
    setLoading(false)
    if (error) { setError(error.message); return }
    router.push('/projects')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Sign in to ETSYcratch</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" value={email} onChange={e => setEmail(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" type="password" value={password} onChange={e => setPassword(e.target.value)} required />
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? 'Signing in...' : 'Sign in'}
          </Button>
          <p className="text-sm text-center text-gray-600">
            No account? <Link href="/register" className="underline">Register</Link>
          </p>
        </form>
      </CardContent>
    </Card>
  )
}
```

- [ ] **Step 3: Write register page**

```tsx
// app/(auth)/register/page.tsx
'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Link from 'next/link'

export default function RegisterPage() {
  const router = useRouter()
  const supabase = createClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const { error } = await supabase.auth.signUp({ email, password })
    setLoading(false)
    if (error) { setError(error.message); return }
    router.push('/projects')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Create your account</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" type="email" value={email} onChange={e => setEmail(e.target.value)} required />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" type="password" value={password} onChange={e => setPassword(e.target.value)} minLength={6} required />
          </div>
          {error && <p className="text-sm text-red-600">{error}</p>}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? 'Creating account...' : 'Create account'}
          </Button>
          <p className="text-sm text-center text-gray-600">
            Have an account? <Link href="/login" className="underline">Sign in</Link>
          </p>
        </form>
      </CardContent>
    </Card>
  )
}
```

- [ ] **Step 4: Commit**

```bash
git add app/\(auth\)/
git commit -m "feat: add login and register pages"
```

---

### Task 10: Projects API + Projects Page

**Files:**
- Create: `app/api/projects/route.ts`
- Create: `app/api/projects/[id]/route.ts`
- Create: `app/(dashboard)/layout.tsx`
- Create: `app/(dashboard)/projects/page.tsx`
- Create: `app/(dashboard)/projects/new/page.tsx`

- [ ] **Step 1: Write projects API route**

```typescript
// app/api/projects/route.ts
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
```

- [ ] **Step 2: Write single project route**

```typescript
// app/api/projects/[id]/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { getProjectById } from '@/lib/db/projects'

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthUser()
    const project = await getProjectById(params.id, user.id)
    if (!project) return NextResponse.json({ error: 'Not found' }, { status: 404 })
    return NextResponse.json(project)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
```

- [ ] **Step 3: Write dashboard layout**

```tsx
// app/(dashboard)/layout.tsx
import { getAuthUser } from '@/lib/auth/get-user'
import { redirect } from 'next/navigation'
import Link from 'next/link'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  try {
    await getAuthUser()
  } catch {
    redirect('/login')
  }

  return (
    <div className="min-h-screen bg-gray-50">
      <nav className="bg-white border-b px-6 py-3 flex items-center gap-4">
        <Link href="/projects" className="font-semibold text-gray-900">ETSYcratch</Link>
      </nav>
      <main className="max-w-6xl mx-auto px-6 py-8">{children}</main>
    </div>
  )
}
```

- [ ] **Step 4: Write projects list page**

```tsx
// app/(dashboard)/projects/page.tsx
import Link from 'next/link'
import { getAuthUser } from '@/lib/auth/get-user'
import { getProjectsByUser } from '@/lib/db/projects'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Badge } from '@/components/ui/badge'

export default async function ProjectsPage() {
  const user = await getAuthUser()
  const projects = await getProjectsByUser(user.id)

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Projects</h1>
        <Button asChild>
          <Link href="/projects/new">New Project</Link>
        </Button>
      </div>

      {projects.length === 0 && (
        <div className="text-center py-16 text-gray-500">
          <p className="text-lg">No projects yet.</p>
          <p className="text-sm mt-1">Create your first project to get started.</p>
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
        {projects.map(project => (
          <Link key={project.id} href={`/projects/${project.id}/designs`}>
            <Card className="hover:shadow-md transition-shadow cursor-pointer">
              <CardHeader>
                <CardTitle className="text-base">{project.name}</CardTitle>
              </CardHeader>
              <CardContent className="flex items-center gap-2">
                <Badge variant="outline">{project.source_type}</Badge>
                <Badge variant="secondary">{project.status}</Badge>
              </CardContent>
            </Card>
          </Link>
        ))}
      </div>
    </div>
  )
}
```

- [ ] **Step 5: Write new project page**

```tsx
// app/(dashboard)/projects/new/page.tsx
'use client'
import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'

export default function NewProjectPage() {
  const router = useRouter()
  const [name, setName] = useState('')
  const [sourceType, setSourceType] = useState<'excel' | 'png'>('excel')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setError(null)
    setLoading(true)
    const res = await fetch('/api/projects', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, source_type: sourceType }),
    })
    setLoading(false)
    if (!res.ok) { setError('Failed to create project'); return }
    const project = await res.json()
    router.push(`/projects/${project.id}/designs`)
  }

  return (
    <div className="max-w-md mx-auto">
      <Card>
        <CardHeader>
          <CardTitle>New Project</CardTitle>
        </CardHeader>
        <CardContent>
          <form onSubmit={handleSubmit} className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="name">Project Name</Label>
              <Input id="name" value={name} onChange={e => setName(e.target.value)} required />
            </div>
            <div className="space-y-2">
              <Label>Design Source</Label>
              <div className="flex gap-3">
                {(['excel', 'png'] as const).map(type => (
                  <button
                    key={type}
                    type="button"
                    onClick={() => setSourceType(type)}
                    className={`flex-1 py-2 px-4 rounded border text-sm font-medium transition-colors ${
                      sourceType === type
                        ? 'bg-black text-white border-black'
                        : 'bg-white text-gray-700 border-gray-300 hover:border-gray-400'
                    }`}
                  >
                    {type === 'excel' ? 'Excel Import' : 'PNG Upload'}
                  </button>
                ))}
              </div>
            </div>
            {error && <p className="text-sm text-red-600">{error}</p>}
            <Button type="submit" className="w-full" disabled={loading || !name.trim()}>
              {loading ? 'Creating...' : 'Create Project'}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
```

- [ ] **Step 6: Commit**

```bash
git add app/api/projects/ app/\(dashboard\)/
git commit -m "feat: add projects API, list page, and new project page"
```

---

### Task 11: Excel Upload API

**Files:**
- Create: `app/api/excel/upload/route.ts`

- [ ] **Step 1: Write implementation**

```typescript
// app/api/excel/upload/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership, createDesign } from '@/lib/db/designs'
import { isSafeUrl, fetchSafe } from '@/lib/ssrf/check-url'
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
    const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { header: 1 }) as unknown[][]
    for (const row of rows) {
      for (const cell of row) {
        if (typeof cell === 'string' && /^https?:\/\//i.test(cell.trim())) {
          urls.push(cell.trim())
        }
      }
    }
  }
  return [...new Set(urls)].slice(0, MAX_ROWS)
}

export async function POST(request: Request) {
  try {
    const user = await getAuthUser()
    const formData = await request.formData()
    const file = formData.get('file') as File | null
    const projectId = formData.get('project_id') as string | null

    if (!file || !projectId) {
      return NextResponse.json({ error: 'file and project_id required' }, { status: 400 })
    }

    const owned = await verifyProjectOwnership(projectId, user.id)
    if (!owned) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (!file.name.endsWith('.xlsx')) {
      return NextResponse.json({ error: 'Only .xlsx files accepted' }, { status: 400 })
    }
    if (file.size > MAX_EXCEL_SIZE) {
      return NextResponse.json({ error: 'File too large (max 5MB)' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const workbook = XLSX.read(buffer, { type: 'buffer' })
    const urls = extractUrlsFromSheet(workbook)

    if (urls.length === 0) {
      return NextResponse.json({ error: 'No image URLs found in file' }, { status: 400 })
    }

    const results = await Promise.allSettled(
      urls.map(async (url) => {
        if (!isSafeUrl(url)) {
          await createDesign({
            project_id: projectId,
            source_type: 'excel',
            original_url: url,
            cloudinary_public_id: null,
            preview_url: null,
            status: 'failed',
            is_selected: false,
            error_message: 'Blocked URL',
            user_id: user.id,
          } as Parameters<typeof createDesign>[0])
          return { url, status: 'failed', error: 'Blocked URL' }
        }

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
          return { url, status: 'loaded', preview_url: uploaded.secure_url }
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
          return { url, status: 'failed', error: message }
        }
      })
    )

    const summary = results.map(r => r.status === 'fulfilled' ? r.value : { status: 'failed', error: 'Unexpected error' })
    return NextResponse.json({ results: summary })
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
```

- [ ] **Step 2: Commit**

```bash
git add app/api/excel/
git commit -m "feat: add Excel upload and image fetch API with SSRF protection"
```

---

### Task 12: PNG Upload API

**Files:**
- Create: `app/api/designs/upload-png/route.ts`

- [ ] **Step 1: Write implementation**

```typescript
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
      return NextResponse.json({ error: 'file and project_id required' }, { status: 400 })
    }

    const owned = await verifyProjectOwnership(projectId, user.id)
    if (!owned) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })

    if (file.size > MAX_PNG_SIZE) {
      return NextResponse.json({ error: 'File too large (max 10MB)' }, { status: 400 })
    }

    const buffer = Buffer.from(await file.arrayBuffer())
    const fileType = await fileTypeFromBuffer(buffer)

    if (!fileType || fileType.mime !== 'image/png') {
      return NextResponse.json({ error: 'Only PNG files accepted' }, { status: 400 })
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
```

- [ ] **Step 2: Commit**

```bash
git add app/api/designs/upload-png/
git commit -m "feat: add PNG upload API with MIME validation"
```

---

### Task 13: Design Selection API + Designs Read Endpoint

**Files:**
- Create: `app/api/designs/select/route.ts`
- Create: `app/api/projects/[id]/designs/route.ts`

- [ ] **Step 1: Write selection API**

```typescript
// app/api/designs/select/route.ts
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
```

- [ ] **Step 2: Write designs read endpoint**

```typescript
// app/api/projects/[id]/designs/route.ts
import { NextResponse } from 'next/server'
import { getAuthUser } from '@/lib/auth/get-user'
import { verifyProjectOwnership, getDesignsByProject } from '@/lib/db/designs'

export async function GET(_req: Request, { params }: { params: { id: string } }) {
  try {
    const user = await getAuthUser()
    const owned = await verifyProjectOwnership(params.id, user.id)
    if (!owned) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
    const designs = await getDesignsByProject(params.id)
    return NextResponse.json(designs)
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
}
```

- [ ] **Step 3: Commit**

```bash
git add app/api/designs/select/ app/api/projects/
git commit -m "feat: add design selection API and designs read endpoint"
```

---

### Task 14: Import Page UI

**Files:**
- Create: `components/designs/DesignTable.tsx`
- Create: `components/designs/DesignPreviewCard.tsx`
- Create: `components/designs/SelectionBar.tsx`
- Create: `hooks/useDesigns.ts`
- Create: `app/(dashboard)/projects/[id]/designs/page.tsx`

- [ ] **Step 1: Write useDesigns hook**

```typescript
// hooks/useDesigns.ts
'use client'
import { useState, useEffect, useCallback } from 'react'
import type { Design } from '@/types'

export function useDesigns(projectId: string) {
  const [designs, setDesigns] = useState<Design[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetch_ = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/designs`)
    if (!res.ok) { setError('Failed to load designs'); return }
    const data = await res.json()
    setDesigns(data)
    setLoading(false)
  }, [projectId])

  useEffect(() => {
    fetch_()
  }, [fetch_])

  const toggleSelection = async (designId: string, selected: boolean) => {
    await fetch('/api/designs/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: projectId, design_ids: [designId], selected }),
    })
    setDesigns(prev => prev.map(d => d.id === designId ? { ...d, is_selected: selected } : d))
  }

  return { designs, loading, error, refresh: fetch_, toggleSelection }
}
```

- [ ] **Step 2: Write DesignTable component**

```tsx
// components/designs/DesignTable.tsx
'use client'
import { useReactTable, getCoreRowModel, flexRender, type ColumnDef } from '@tanstack/react-table'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import type { Design } from '@/types'

interface Props {
  designs: Design[]
  onToggle: (id: string, selected: boolean) => void
}

export function DesignTable({ designs, onToggle }: Props) {
  const columns: ColumnDef<Design>[] = [
    {
      id: 'select',
      header: '',
      cell: ({ row }) => (
        <Checkbox
          checked={row.original.is_selected}
          disabled={row.original.status === 'failed'}
          onCheckedChange={checked => onToggle(row.original.id, !!checked)}
        />
      ),
    },
    {
      accessorKey: 'preview_url',
      header: 'Preview',
      cell: ({ getValue }) => {
        const url = getValue<string | null>()
        return url ? (
          <img src={url} alt="preview" className="w-12 h-12 object-cover rounded" />
        ) : (
          <div className="w-12 h-12 bg-gray-100 rounded" />
        )
      },
    },
    {
      accessorKey: 'original_url',
      header: 'URL',
      cell: ({ getValue }) => (
        <span className="text-xs text-gray-600 truncate max-w-xs block">{getValue<string>()}</span>
      ),
    },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ getValue }) => {
        const status = getValue<string>()
        const variant = status === 'failed' ? 'destructive' : status === 'loaded' ? 'default' : 'secondary'
        return <Badge variant={variant}>{status}</Badge>
      },
    },
    {
      accessorKey: 'error_message',
      header: 'Error',
      cell: ({ getValue }) => {
        const msg = getValue<string | null>()
        return msg ? <span className="text-xs text-red-600">{msg}</span> : null
      },
    },
  ]

  const table = useReactTable({ data: designs, columns, getCoreRowModel: getCoreRowModel() })

  return (
    <div className="border rounded-lg overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 border-b">
          {table.getHeaderGroups().map(hg => (
            <tr key={hg.id}>
              {hg.headers.map(h => (
                <th key={h.id} className="px-4 py-3 text-left font-medium text-gray-600">
                  {flexRender(h.column.columnDef.header, h.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y">
          {table.getRowModel().rows.map(row => (
            <tr key={row.id} className={row.original.is_selected ? 'bg-blue-50' : 'bg-white'}>
              {row.getVisibleCells().map(cell => (
                <td key={cell.id} className="px-4 py-3">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {designs.length === 0 && (
        <div className="text-center py-8 text-gray-400">No designs yet</div>
      )}
    </div>
  )
}
```

- [ ] **Step 3: Write SelectionBar component**

```tsx
// components/designs/SelectionBar.tsx
'use client'
import { useRouter } from 'next/navigation'
import { Button } from '@/components/ui/button'

interface Props {
  projectId: string
  selectedCount: number
}

export function SelectionBar({ projectId, selectedCount }: Props) {
  const router = useRouter()
  return (
    <div className="flex items-center justify-between bg-white border-t px-6 py-4 sticky bottom-0">
      <span className="text-sm text-gray-600">
        {selectedCount} design{selectedCount !== 1 ? 's' : ''} selected
      </span>
      <Button
        disabled={selectedCount === 0}
        onClick={() => router.push(`/projects/${projectId}/generation`)}
      >
        Continue to Generation
      </Button>
    </div>
  )
}
```

- [ ] **Step 4: Write import page**

```tsx
// app/(dashboard)/projects/[id]/designs/page.tsx
'use client'
import { useState, useCallback } from 'react'
import { useParams } from 'next/navigation'
import { useDropzone } from 'react-dropzone'
import { useDesigns } from '@/hooks/useDesigns'
import { DesignTable } from '@/components/designs/DesignTable'
import { SelectionBar } from '@/components/designs/SelectionBar'
import { Button } from '@/components/ui/button'

export default function DesignsPage() {
  const { id: projectId } = useParams<{ id: string }>()
  const { designs, loading, refresh, toggleSelection } = useDesigns(projectId)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const selectedCount = designs.filter(d => d.is_selected).length

  const handleExcelDrop = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setUploading(true)
    setUploadError(null)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('project_id', projectId)
    const res = await fetch('/api/excel/upload', { method: 'POST', body: fd })
    setUploading(false)
    if (!res.ok) { setUploadError('Upload failed'); return }
    await refresh()
  }, [projectId, refresh])

  const handlePngDrop = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setUploading(true)
    setUploadError(null)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('project_id', projectId)
    const res = await fetch('/api/designs/upload-png', { method: 'POST', body: fd })
    setUploading(false)
    if (!res.ok) { setUploadError('Upload failed'); return }
    await refresh()
  }, [projectId, refresh])

  const { getRootProps: getExcelProps, getInputProps: getExcelInput, isDragActive: isExcelActive } =
    useDropzone({ onDrop: handleExcelDrop, accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] }, maxFiles: 1 })

  const { getRootProps: getPngProps, getInputProps: getPngInput, isDragActive: isPngActive } =
    useDropzone({ onDrop: handlePngDrop, accept: { 'image/png': ['.png'] }, maxFiles: 1 })

  return (
    <div className="space-y-6 pb-24">
      <h1 className="text-2xl font-bold">Import Designs</h1>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div
          {...getExcelProps()}
          className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
            isExcelActive ? 'border-blue-400 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
          }`}
        >
          <input {...getExcelInput()} />
          <p className="font-medium text-gray-700">Upload Excel (.xlsx)</p>
          <p className="text-sm text-gray-400 mt-1">Contains image URLs</p>
        </div>

        <div
          {...getPngProps()}
          className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
            isPngActive ? 'border-blue-400 bg-blue-50' : 'border-gray-300 hover:border-gray-400'
          }`}
        >
          <input {...getPngInput()} />
          <p className="font-medium text-gray-700">Upload PNG directly</p>
          <p className="text-sm text-gray-400 mt-1">Single PNG file</p>
        </div>
      </div>

      {uploading && <p className="text-sm text-gray-500">Processing upload...</p>}
      {uploadError && <p className="text-sm text-red-600">{uploadError}</p>}

      {loading ? (
        <p className="text-gray-400">Loading designs...</p>
      ) : (
        <DesignTable designs={designs} onToggle={toggleSelection} />
      )}

      <SelectionBar projectId={projectId} selectedCount={selectedCount} />
    </div>
  )
}
```

- [ ] **Step 5: Commit**

```bash
git add components/designs/ hooks/ app/\(dashboard\)/projects/
git commit -m "feat: add import page with Excel/PNG upload, design table, and selection"
```

---

## Phase 1 Complete

At this point you have:
- Next.js app with Supabase auth (login/register/middleware)
- Full DB schema with RLS on all tables
- Project creation and listing
- Excel import with concurrent image fetching + SSRF protection
- PNG direct upload with MIME validation
- Design table with multi-select and persistent selection state
- Continue button → generation page (built in Phase 2)

**Next plan:** `2026-04-02-phase-2-png-generation.md`
