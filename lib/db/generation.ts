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
