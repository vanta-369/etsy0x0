'use client'

import { useState, useRef, useCallback, useEffect } from 'react'
import { toast } from 'sonner'

// ─── Public types (kept stable so projects/page.tsx keeps working) ───────────

export interface StudioAsset {
  id: string
  label: string
  afterUrl: string
  blob: Blob
}

interface Props {
  asset?: StudioAsset | null
  onAssetUpdate?: (updated: StudioAsset) => void
}

const MAX_FILE_BYTES = 10 * 1024 * 1024
const ACCEPT_MIMES   = ['image/png', 'image/jpeg', 'image/webp']

function revoke(url?: string | null) {
  if (url && url.startsWith('blob:')) URL.revokeObjectURL(url)
}

async function blobToBase64(blob: Blob): Promise<string> {
  const buf = await blob.arrayBuffer()
  let binary = ''
  const bytes = new Uint8Array(buf)
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i])
  return btoa(binary)
}

export default function StudioTools({ asset, onAssetUpdate }: Props) {
  const [originalUrl,  setOriginalUrl]  = useState<string | null>(null)
  const [originalBlob, setOriginalBlob] = useState<Blob | null>(null)
  const [originalName, setOriginalName] = useState('')

  const [resultUrl,  setResultUrl]  = useState<string | null>(null)
  const [resultBlob, setResultBlob] = useState<Blob | null>(null)

  const [error, setError]           = useState<string | null>(null)
  const [processing, setProcessing] = useState(false)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const lastAssetId  = useRef<string | null>(null)

  useEffect(() => {
    if (!asset || asset.id === lastAssetId.current) return
    lastAssetId.current = asset.id
    revoke(originalUrl); revoke(resultUrl)
    setOriginalBlob(asset.blob)
    setOriginalUrl(asset.afterUrl)
    setOriginalName(asset.label)
    setResultUrl(null); setResultBlob(null)
    setError(null)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asset?.id])

  useEffect(() => () => {
    revoke(originalUrl); revoke(resultUrl)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadFile = useCallback((file: File) => {
    if (!ACCEPT_MIMES.includes(file.type)) { setError('Only PNG / JPEG / WebP are supported'); return }
    if (file.size > MAX_FILE_BYTES) {
      setError(`File too large (${(file.size / 1024 / 1024).toFixed(1)} MB) — max 10 MB`); return
    }
    revoke(originalUrl); revoke(resultUrl)
    const url = URL.createObjectURL(file)
    setOriginalUrl(url)
    setOriginalBlob(file)
    setOriginalName(file.name.replace(/\.[^.]+$/, ''))
    setResultUrl(null); setResultBlob(null)
    setError(null)
    lastAssetId.current = null
  }, [originalUrl, resultUrl])

  const onDrop = (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault()
    const f = e.dataTransfer.files?.[0]
    if (f) loadFile(f)
  }

  const process = useCallback(async () => {
    if (!originalBlob) { toast.error('Pick or drop an image first'); return }
    setProcessing(true)
    setError(null)
    try {
      const base64 = await blobToBase64(originalBlob)
      const res = await fetch('/api/remove-background', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64 }),
      })
      if (!res.ok) {
        const errData = await res.json().catch(() => ({}))
        throw new Error(errData.error || `API error ${res.status}`)
      }
      const data = await res.json() as { imageData: string; mimeType: string }
      const binary = atob(data.imageData)
      const bytes  = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      const out = new Blob([bytes], { type: data.mimeType ?? 'image/png' })

      revoke(resultUrl)
      const url = URL.createObjectURL(out)
      setResultBlob(out)
      setResultUrl(url)
      toast.success('Background removed')
    } catch (e) {
      const msg = e instanceof Error ? e.message : 'Background removal failed'
      setError(msg)
      toast.error(msg)
    } finally {
      setProcessing(false)
    }
  }, [originalBlob, resultUrl])

  const download = () => {
    if (!resultBlob || !resultUrl) return
    const a = document.createElement('a')
    a.href = resultUrl
    a.download = `${originalName || 'image'}-no-bg.png`
    a.click()
  }

  const applyToPipeline = () => {
    if (!asset || !resultBlob || !resultUrl) return
    onAssetUpdate?.({ ...asset, afterUrl: resultUrl, blob: resultBlob })
    toast.success('Applied transparent PNG to pipeline')
  }

  const reset = () => {
    revoke(originalUrl); revoke(resultUrl)
    setOriginalUrl(null); setOriginalBlob(null); setOriginalName('')
    setResultUrl(null);   setResultBlob(null)
    setError(null)
    lastAssetId.current = null
  }

  const hasSomething = !!originalBlob || !!resultBlob

  return (
    <div className="flex-1 flex flex-col bg-[#0f0f0f] overflow-auto min-w-0">

      {/* Toolbar */}
      <div className="px-5 py-3 border-b border-[#2a2a2a] flex items-center gap-3 shrink-0">
        <div className="w-7 h-7 rounded-lg bg-purple-500/20 border border-purple-500/40 flex items-center justify-center shrink-0">
          <svg className="w-4 h-4 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 15l6 6m-6-6v4.8m0-4.8h4.8M9 19.8V15m0 0H4.2M9 15l-6 6M15 4.2V9m0 0h4.8M15 9l6-6M9 4.2V9m0 0H4.2M9 9L3 3" />
          </svg>
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-sm font-bold text-white">Remove Background</h2>
          <p className="text-[11px] text-gray-500 truncate">Powered by Recraft via kie.ai · ~$0.01 / image</p>
        </div>
        <button onClick={reset} disabled={!hasSomething}
          className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
          Reset
        </button>
        <button onClick={() => fileInputRef.current?.click()}
          className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-[#1e1e20] border border-[#333] text-gray-300 hover:border-purple-500/40 hover:text-purple-300 transition-colors">
          {originalBlob ? 'Change image' : 'Upload image'}
        </button>
        <input ref={fileInputRef} type="file" accept={ACCEPT_MIMES.join(',')} className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) loadFile(f); e.target.value = '' }} />
      </div>

      {/* Previews */}
      <div className="flex-1 p-5 grid gap-5 grid-cols-1 md:grid-cols-2 items-start">

        {/* Original */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wide font-semibold text-gray-500">Original</span>
            {originalName && <span className="text-[10px] text-gray-600 truncate max-w-[60%]">{originalName}</span>}
          </div>
          {originalUrl ? (
            <div className="aspect-square rounded-2xl overflow-hidden border border-[#2a2a2a] bg-[#161618]"
              style={{ backgroundImage: 'repeating-conic-gradient(#141416 0% 25%, #1a1a1c 0% 50%)', backgroundSize: '20px 20px' }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={originalUrl} alt="original" className="w-full h-full object-contain" />
            </div>
          ) : (
            <div
              onDrop={onDrop}
              onDragOver={e => e.preventDefault()}
              onClick={() => fileInputRef.current?.click()}
              className="aspect-square rounded-2xl border-2 border-dashed border-[#333] hover:border-purple-500/40 bg-[#131315] flex flex-col items-center justify-center gap-3 cursor-pointer transition-colors px-4 text-center"
            >
              <svg className="w-10 h-10 text-gray-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              <p className="text-sm text-gray-400">Drop image here, or click to browse</p>
              <p className="text-[11px] text-gray-600">PNG · JPEG · WebP · up to 10 MB</p>
            </div>
          )}
        </div>

        {/* Result */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="text-[10px] uppercase tracking-wide font-semibold text-gray-500">Transparent result</span>
            {resultBlob && (
              <div className="flex gap-1.5">
                {asset && onAssetUpdate && (
                  <button onClick={applyToPipeline}
                    className="px-2.5 py-1 rounded-md text-[10px] font-semibold bg-purple-500/10 border border-purple-500/40 text-purple-300 hover:bg-purple-500/20 transition-colors">
                    Apply to pipeline
                  </button>
                )}
                <button onClick={download}
                  className="flex items-center gap-1 px-2.5 py-1 rounded-md text-[10px] font-bold bg-green-500/10 border border-green-500/40 text-green-400 hover:bg-green-500/20 transition-colors">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Download PNG
                </button>
              </div>
            )}
          </div>
          <div className="aspect-square rounded-2xl overflow-hidden border border-[#2a2a2a]"
            style={{ backgroundImage: 'repeating-conic-gradient(#1a1a1a 0% 25%, #222 0% 50%)', backgroundSize: '14px 14px' }}>
            {resultUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={resultUrl} alt="transparent result" className="w-full h-full object-contain" />
            ) : (
              <div className="w-full h-full flex items-center justify-center">
                <p className="text-xs text-gray-600">
                  {processing ? 'Removing background…' : 'Result appears here after processing'}
                </p>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Status + primary action */}
      <div className="px-5 py-4 border-t border-[#2a2a2a] bg-[#131315] space-y-3 shrink-0">
        {error && (
          <div className="text-xs text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-3 py-2">
            {error}
          </div>
        )}
        <div className="flex items-center gap-3 flex-wrap">
          <p className="text-[11px] text-gray-600 flex-1 min-w-[180px]">
            Server-side ML segmentation (Recraft). Typically completes in 5–15 seconds per image.
          </p>
          <button onClick={process} disabled={!originalBlob || processing}
            className="flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-bold bg-purple-600 hover:bg-purple-500 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap">
            {processing ? (
              <>
                <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                Removing…
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                </svg>
                Remove Background
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  )
}
