// lib/db/projects.ts
import { createServerClient } from '@/lib/supabase/server'
import type { Project } from '@/types'

export async function getProjectsByUser(userId: string): Promise<Project[]> {
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('projects')
    .select('*')
    .eq('user_id', userId)
    .order('created_at', { ascending: false })
  if (error) throw error
  return data
}

export async function getProjectById(id: string, userId: string): Promise<Project | null> {
  const supabase = await createServerClient()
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
  const supabase = await createServerClient()
  const { data, error } = await supabase
    .from('projects')
    .insert({ user_id: userId, name, source_type: sourceType, status: 'draft' })
    .select()
    .single()
  if (error) throw error
  return data
}
