// lib/db/designs.ts
import { createServerClient } from '@/lib/supabase/server'
import type { Design } from '@/types'

export async function getDesignsByProject(projectId: string): Promise<Design[]> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('designs')
    .select('*')
    .eq('project_id', projectId)
    .order('created_at', { ascending: true })
  if (error) throw error
  return data
}

export interface CreateDesignInput {
  project_id: string
  source_type: 'excel' | 'png'
  original_url: string | null
  cloudinary_public_id: string | null
  preview_url: string | null
  status: 'pending' | 'loaded' | 'failed' | 'selected' | 'generated'
  is_selected: boolean
  error_message: string | null
}

export async function createDesign(design: CreateDesignInput): Promise<Design> {
  const supabase = await createServerClient()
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
  const supabase = await createServerClient()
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
  const supabase = await createServerClient()
  const { data } = await supabase
    .from('projects')
    .select('id')
    .eq('id', projectId)
    .eq('user_id', userId)
    .single()
  return !!data
}
