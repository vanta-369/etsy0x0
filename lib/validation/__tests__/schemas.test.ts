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
    const result = GeneratePngsSchema.safeParse({ project_id: '00000000-0000-0000-0000-000000000000', size: 1024, background: 'white', padding: 10 })
    expect(result.success).toBe(true)
  })
  it('rejects padding > 20', () => {
    const result = GeneratePngsSchema.safeParse({ project_id: '00000000-0000-0000-0000-000000000000', size: 1024, background: 'white', padding: 25 })
    expect(result.success).toBe(false)
  })
})
