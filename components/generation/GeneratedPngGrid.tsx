// components/generation/GeneratedPngGrid.tsx
'use client'
import { useState } from 'react'
import JSZip from 'jszip'
import { Download, Loader2, XCircle, CheckCircle2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { GeneratedPng, DesignGenerationJob } from '@/types'

interface Props {
  pngs: GeneratedPng[]
  job: DesignGenerationJob | null
}

async function downloadSingle(url: string, filename: string): Promise<void> {
  const res = await fetch(url)
  const blob = await res.blob()
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = filename
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(objectUrl)
}

async function downloadAllAsZip(pngs: GeneratedPng[]): Promise<void> {
  const zip = new JSZip()
  const folder = zip.folder('generated-pngs')!

  await Promise.all(
    pngs
      .filter((p) => p.status === 'success' && p.output_url)
      .map(async (p, i) => {
        const res = await fetch(p.output_url!)
        const arrayBuffer = await res.arrayBuffer()
        folder.file(`design-${String(i + 1).padStart(3, '0')}.png`, arrayBuffer)
      })
  )

  const blob = await zip.generateAsync({ type: 'blob' })
  const objectUrl = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = objectUrl
  a.download = 'generated-pngs.zip'
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(objectUrl)
}

function StatusIcon({ status }: { status: GeneratedPng['status'] }) {
  if (status === 'processing') return <Loader2 className="w-4 h-4 animate-spin text-blue-500" aria-label="Processing" />
  if (status === 'success') return <CheckCircle2 className="w-4 h-4 text-green-500" aria-label="Success" />
  return <XCircle className="w-4 h-4 text-red-500" aria-label="Failed" />
}

export function GeneratedPngGrid({ pngs, job }: Props) {
  const [zipping, setZipping] = useState(false)

  const successPngs = pngs.filter((p) => p.status === 'success' && p.output_url)
  const isTerminal = job?.status === 'completed' || job?.status === 'failed' || job?.status === 'partial_failed'

  const handleDownloadAll = async () => {
    if (successPngs.length === 0) return
    setZipping(true)
    try {
      await downloadAllAsZip(successPngs)
    } finally {
      setZipping(false)
    }
  }

  if (pngs.length === 0 && !job) return null

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div className="space-y-0.5">
          <h2 className="text-lg font-semibold text-gray-900">Generated PNGs</h2>
          {job && (
            <p className="text-sm text-gray-500">
              Status:{' '}
              <span className={
                job.status === 'completed' ? 'text-green-600 font-medium' :
                job.status === 'failed' ? 'text-red-600 font-medium' :
                job.status === 'partial_failed' ? 'text-amber-600 font-medium' :
                'text-blue-600 font-medium'
              }>{job.status}</span>
              {job.error_message && <span className="ml-2 text-red-500">— {job.error_message}</span>}
            </p>
          )}
        </div>
        {isTerminal && successPngs.length > 0 && (
          <Button variant="outline" size="sm" onClick={handleDownloadAll} disabled={zipping} className="gap-2">
            {zipping ? <Loader2 className="w-4 h-4 animate-spin" /> : <Download className="w-4 h-4" />}
            {zipping ? 'Zipping…' : `Download all (${successPngs.length})`}
          </Button>
        )}
      </div>

      {pngs.length > 0 ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-4">
          {pngs.map((png, i) => (
            <div key={png.id} className="group relative border rounded-lg overflow-hidden bg-gray-50">
              <div
                className="w-full aspect-square"
                style={{ backgroundImage: 'repeating-conic-gradient(#e5e7eb 0% 25%, white 0% 50%)', backgroundSize: '16px 16px' }}
              >
                {png.output_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={png.output_url} alt={`Generated PNG ${i + 1}`} className="w-full h-full object-contain" loading="lazy" />
                ) : (
                  <div className="w-full h-full flex items-center justify-center">
                    <StatusIcon status={png.status} />
                  </div>
                )}
              </div>
              <div className="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors flex items-end justify-between p-2">
                <StatusIcon status={png.status} />
                {png.status === 'success' && png.output_url && (
                  <button
                    type="button"
                    aria-label={`Download PNG ${i + 1}`}
                    className="opacity-0 group-hover:opacity-100 transition-opacity bg-white rounded-md p-1 shadow hover:bg-gray-100"
                    onClick={() => downloadSingle(png.output_url!, `design-${String(i + 1).padStart(3, '0')}.png`)}
                  >
                    <Download className="w-4 h-4 text-gray-700" />
                  </button>
                )}
              </div>
              {png.status === 'failed' && png.error_message && (
                <div className="absolute bottom-0 inset-x-0 bg-red-600 text-white text-xs px-2 py-1 truncate">
                  {png.error_message}
                </div>
              )}
            </div>
          ))}
        </div>
      ) : (
        <div className="border rounded-lg py-12 text-center text-gray-400">
          {job?.status === 'processing' || job?.status === 'queued' ? 'Processing designs…' : 'No results yet'}
        </div>
      )}
    </div>
  )
}
