// app/(dashboard)/projects/[id]/generation/page.tsx
'use client'
import { useState, useCallback, useEffect } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { toast } from 'sonner'
import { Loader2, ArrowLeft } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { GenerationOptions } from '@/components/generation/GenerationOptions'
import type { GenerationValues } from '@/components/generation/GenerationOptions'
import { GeneratedPngGrid } from '@/components/generation/GeneratedPngGrid'
import { useGenerationJob } from '@/hooks/useGenerationJob'
import { useDesigns } from '@/hooks/useDesigns'

const DEFAULT_OPTIONS: GenerationValues = {
  size: 1024,
  background: 'transparent',
  padding: 5,
}

export default function GenerationPage() {
  const { id: projectId } = useParams<{ id: string }>()
  const router = useRouter()

  const { designs, loading: designsLoading } = useDesigns(projectId)
  const selectedDesigns = designs.filter((d) => d.is_selected)

  const [options, setOptions] = useState<GenerationValues>(DEFAULT_OPTIONS)
  const [generating, setGenerating] = useState(false)
  const [pollActive, setPollActive] = useState(false)

  const { job, pngs, polling, error: pollError, refresh } = useGenerationJob(
    projectId,
    pollActive
  )

  useEffect(() => {
    if (
      job &&
      (job.status === 'completed' || job.status === 'failed' || job.status === 'partial_failed')
    ) {
      setGenerating(false)
      setPollActive(false)
      if (job.status === 'completed') {
        toast.success('PNG generation complete!')
      } else if (job.status === 'partial_failed') {
        toast.warning(`Generation finished with some failures: ${job.error_message}`)
      } else {
        toast.error(`Generation failed: ${job.error_message ?? 'Unknown error'}`)
      }
    }
  }, [job])

  const handleGenerate = useCallback(async () => {
    if (selectedDesigns.length === 0) {
      toast.error('Please select at least one design first')
      return
    }

    setGenerating(true)
    setPollActive(false)

    try {
      const res = await fetch('/api/designs/generate-pngs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          project_id: projectId,
          size: options.size,
          background: options.background,
          padding: options.padding,
        }),
      })

      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        const message = typeof data.error === 'string' ? data.error : 'Failed to start generation'
        toast.error(message)
        setGenerating(false)
        return
      }

      await refresh()
      setPollActive(true)
    } catch {
      toast.error('Network error — could not start generation')
      setGenerating(false)
    }
  }, [options, projectId, selectedDesigns.length, refresh])

  const isIdle = !generating && !polling
  const showProgress = generating || polling || (job && job.status !== 'queued' && pngs.length > 0)

  return (
    <div className="space-y-6 pb-12">
      <div className="flex items-center gap-3">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => router.push(`/projects/${projectId}/designs`)}
          className="gap-1 text-gray-600"
        >
          <ArrowLeft className="w-4 h-4" />
          Back to designs
        </Button>
      </div>

      <h1 className="text-2xl font-bold text-gray-900">Generate PNGs</h1>

      {designsLoading ? (
        <div className="flex items-center gap-2 text-gray-500">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading designs…
        </div>
      ) : (
        <p className="text-sm text-gray-600">
          {selectedDesigns.length === 0
            ? 'No designs selected.'
            : `${selectedDesigns.length} design${selectedDesigns.length !== 1 ? 's' : ''} selected for generation.`}
        </p>
      )}

      <GenerationOptions
        values={options}
        onChange={setOptions}
        onGenerate={handleGenerate}
        disabled={generating || polling}
        selectedCount={selectedDesigns.length}
      />

      {pollError && (
        <p className="text-sm text-red-600" role="alert">{pollError}</p>
      )}

      {(generating || polling) && !isIdle && (
        <div className="flex items-center gap-3 py-3 px-4 bg-blue-50 border border-blue-200 rounded-lg">
          <Loader2 className="w-5 h-5 animate-spin text-blue-600 shrink-0" />
          <div>
            <p className="text-sm font-medium text-blue-800">
              {generating && !polling ? 'Starting generation…' : 'Processing designs…'}
            </p>
            {pngs.length > 0 && (
              <p className="text-xs text-blue-600 mt-0.5">
                {pngs.filter((p) => p.status === 'success').length} of {pngs.length} complete
              </p>
            )}
          </div>
        </div>
      )}

      {showProgress && <GeneratedPngGrid pngs={pngs} job={job} />}
    </div>
  )
}
