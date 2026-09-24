// hooks/useGenerationJob.ts
'use client'
import { useState, useEffect, useRef, useCallback } from 'react'
import type { DesignGenerationJob, GeneratedPng } from '@/types'

const TERMINAL_STATUSES = new Set(['completed', 'failed', 'partial_failed'])
const POLL_INTERVAL_MS = 3000

export interface GenerationJobState {
  job: DesignGenerationJob | null
  pngs: GeneratedPng[]
  polling: boolean
  error: string | null
}

export function useGenerationJob(
  projectId: string,
  active: boolean
): GenerationJobState & { refresh: () => Promise<void> } {
  const [job, setJob] = useState<DesignGenerationJob | null>(null)
  const [pngs, setPngs] = useState<GeneratedPng[]>([])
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
      const res = await fetch(`/api/projects/${projectId}/generated-pngs`)
      if (!res.ok) {
        setError('Failed to fetch generation status')
        stopPolling()
        return
      }

      const data: { job: DesignGenerationJob | null; pngs: GeneratedPng[] } = await res.json()

      setJob(data.job)
      setPngs(data.pngs)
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

    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPolling(true)
    // eslint-disable-next-line react-hooks/set-state-in-effect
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

  return { job, pngs, polling, error, refresh }
}
