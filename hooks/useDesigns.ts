'use client'
import { useState, useEffect, useCallback } from 'react'
import type { Design } from '@/types'

export function useDesigns(projectId: string) {
  const [designs, setDesigns] = useState<Design[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const fetchDesigns = useCallback(async () => {
    const res = await fetch(`/api/projects/${projectId}/designs`)
    if (!res.ok) { setError('Failed to load designs'); setLoading(false); return }
    const data = await res.json()
    setDesigns(data)
    setLoading(false)
  }, [projectId])

  useEffect(() => {
    fetchDesigns()
  }, [fetchDesigns])

  const toggleSelection = async (designId: string, selected: boolean) => {
    // Optimistic update
    setDesigns(prev => prev.map(d => d.id === designId ? { ...d, is_selected: selected } : d))
    const res = await fetch('/api/designs/select', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ project_id: projectId, design_ids: [designId], selected }),
    })
    if (!res.ok) {
      // Revert optimistic update on failure
      setDesigns(prev => prev.map(d => d.id === designId ? { ...d, is_selected: !selected } : d))
    }
  }

  return { designs, loading, error, refresh: fetchDesigns, toggleSelection }
}
