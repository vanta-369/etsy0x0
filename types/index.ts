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
