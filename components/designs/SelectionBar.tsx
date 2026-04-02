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
    <div className="flex items-center justify-between bg-white border-t px-6 py-4 sticky bottom-0 shadow-sm">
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
