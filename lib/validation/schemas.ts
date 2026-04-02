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
