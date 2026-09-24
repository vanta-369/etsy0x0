'use client'

import { useState, useEffect, useCallback } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

// ─── Model list (must mirror lib/kie/client.ts KIE_MODELS) ──────────────────

const MODELS: { id: string; label: string; supportsImage: boolean }[] = [
  { id: 'nano-banana-pro',    label: 'Nano Banana Pro',     supportsImage: true  },
  { id: 'nano-banana-2',      label: 'Nano Banana 2',       supportsImage: true  },
  { id: 'nano-banana',        label: 'Nano Banana API',     supportsImage: true  },
  { id: 'gpt-image-2',        label: 'GPT Image 2',         supportsImage: true  },
  { id: '4o-image',           label: '4o Image API',        supportsImage: true  },
  { id: 'flux-2',             label: 'Flux 2',              supportsImage: true  },
  { id: 'flux-kontext',       label: 'Flux.1 Kontext API',  supportsImage: true  },
  { id: 'qwen-image-edit',    label: 'Qwen Image Edit',     supportsImage: true  },
  { id: 'ideogram-character', label: 'Ideogram Character',  supportsImage: true  },
  { id: 'seedream-4-5',       label: 'Seedream 4.5',        supportsImage: false },
  { id: 'seedream-api',       label: 'Seedream API',        supportsImage: false },
  { id: 'imagen-4',           label: 'Imagen 4',            supportsImage: false },
  { id: 'ideogram-v3',        label: 'Ideogram V3',         supportsImage: false },
  { id: 'z-image',            label: 'Z-Image',             supportsImage: false },
]

const ASPECT_RATIOS = ['auto', '1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'] as const
type AspectRatio = typeof ASPECT_RATIOS[number]

// ─── Types ───────────────────────────────────────────────────────────────────

interface TransformImage {
  id: string
  label: string
  url: string
  originalUrl: string | null
}

interface TransformResult {
  id: string
  label: string
  beforeUrl: string
  afterUrl: string
  blob: Blob
}

// ─── Main page ───────────────────────────────────────────────────────────────

export default function AITransformPage() {
  const router = useRouter()
  const [images, setImages] = useState<TransformImage[]>([])
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [prompt, setPrompt] = useState('')
  const [model, setModel] = useState<string>('nano-banana-pro')
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('auto')
  const [transforming, setTransforming] = useState(false)
  const [progress, setProgress] = useState({ done: 0, total: 0, current: '' })
  const [results, setResults] = useState<TransformResult[]>([])
  const [compareId, setCompareId] = useState<string | null>(null)

  const currentModel = MODELS.find(m => m.id === model) ?? MODELS[0]

  // Load images from sessionStorage
  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('transformImages')
      if (!raw) { router.push('/projects'); return }
      const data: TransformImage[] = JSON.parse(raw)
      if (!data.length) { router.push('/projects'); return }
      setImages(data)
      setSelected(new Set(data.map(d => d.id)))
    } catch { router.push('/projects') }
  }, [router])

  const toggleSelect = useCallback((id: string) => {
    setSelected(prev => { const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n })
  }, [])
  const selectAll = () => setSelected(new Set(images.map(i => i.id)))
  const deselectAll = () => setSelected(new Set())

  // ── Transform ──────────────────────────────────────────────────────────────

  // Resize an image URL to a base64 JPEG capped at 1024px on the long edge.
  // Reduces upload payload to Cloudinary and avoids canvas-tainting issues.
  async function imageUrlToBase64(url: string): Promise<string> {
    const blob = await fetch(url).then(r => { if (!r.ok) throw new Error(`Fetch ${r.status}`); return r.blob() })
    const objUrl = URL.createObjectURL(blob)
    try {
      const img = await new Promise<HTMLImageElement>((res, rej) => {
        const i = new Image()
        i.onload = () => res(i)
        i.onerror = () => rej(new Error('Failed to load image'))
        i.src = objUrl
      })
      const MAX = 1024
      const scale = Math.min(1, MAX / Math.max(img.naturalWidth || 1, img.naturalHeight || 1))
      const canvas = document.createElement('canvas')
      canvas.width  = Math.round(img.naturalWidth  * scale)
      canvas.height = Math.round(img.naturalHeight * scale)
      canvas.getContext('2d')!.drawImage(img, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]
    } finally {
      URL.revokeObjectURL(objUrl)
    }
  }

  const handleTransform = async () => {
    if (!prompt.trim()) { toast.error('Enter a transform prompt'); return }
    const toProcess = images.filter(i => selected.has(i.id))
    if (!toProcess.length) { toast.error('Select at least one image'); return }

    setTransforming(true)
    setProgress({ done: 0, total: toProcess.length, current: '' })
    setResults([])

    const newResults: TransformResult[] = []

    for (let i = 0; i < toProcess.length; i++) {
      const img = toProcess[i]
      setProgress({ done: i, total: toProcess.length, current: img.label })

      try {
        // For image-to-image models, send the source as base64.
        // For text-to-image models, omit it — server will skip the upload.
        let base64: string | undefined
        if (currentModel.supportsImage) {
          if (!img.url || img.url.includes('undefined')) throw new Error(`Invalid image URL for "${img.label}"`)
          base64 = await imageUrlToBase64(img.url)
        }

        const res = await fetch('/api/ai-transform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ image: base64, prompt: prompt.trim(), model, aspectRatio }),
        })

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData.error || `API error ${res.status}`)
        }

        const data = await res.json() as { imageData: string; mimeType: string }
        const binary = atob(data.imageData)
        const bytes  = new Uint8Array(binary.length)
        for (let j = 0; j < binary.length; j++) bytes[j] = binary.charCodeAt(j)
        const resultBlob = new Blob([bytes], { type: data.mimeType ?? 'image/png' })
        const afterUrl   = URL.createObjectURL(resultBlob)

        newResults.push({ id: img.id, label: img.label, beforeUrl: img.url, afterUrl, blob: resultBlob })
      } catch (err) {
        console.error('Transform failed:', img.label, err)
        const msg = err instanceof Error ? err.message : 'unknown error'
        toast.error(`Failed: ${img.label} — ${msg}`)
      }

      setProgress({ done: i + 1, total: toProcess.length, current: '' })
    }

    setResults(newResults)
    setTransforming(false)
    if (newResults.length) toast.success(`${newResults.length} image${newResults.length !== 1 ? 's' : ''} transformed!`)
  }

  // ── Downloads ──────────────────────────────────────────────────────────────

  const downloadOne = (r: TransformResult) => {
    const a = document.createElement('a')
    a.href = r.afterUrl; a.download = `${r.label}_transformed.png`; a.click()
  }

  const downloadAll = async () => {
    if (!results.length) return
    const JSZip = (await import('jszip')).default
    const zip = new JSZip()
    results.forEach(r => zip.file(`${r.label}_transformed.png`, r.blob))
    const blob = await zip.generateAsync({ type: 'blob' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob); a.download = 'ai-transforms.zip'; a.click()
  }

  const compareResult = compareId ? results.find(r => r.id === compareId) : null

  // ── Render ─────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col min-h-screen">

      {/* Header */}
      <header className="bg-[#161618] border-b border-[#2a2a2a] px-5 py-3 flex items-center gap-4">
        <button onClick={() => router.push('/projects')}
          className="flex items-center gap-2 text-gray-400 hover:text-white transition-colors">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          <span className="text-sm">Back</span>
        </button>
        <div className="h-5 w-px bg-[#333]" />
        <div className="w-9 h-9 rounded-lg bg-purple-600 flex items-center justify-center shrink-0">
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
          </svg>
        </div>
        <h1 className="text-lg font-bold text-white">AI Design Transform</h1>
        <div className="flex-1" />
        <span className="text-sm text-gray-500">{images.length} images</span>
      </header>

      {/* Content */}
      <div className="flex-1 flex flex-col lg:flex-row">

        {/* Left panel — prompt + controls */}
        <div className="w-full lg:w-80 bg-[#161618] border-b lg:border-b-0 lg:border-r border-[#2a2a2a] p-5 flex flex-col gap-5 shrink-0">

          {/* Model selector */}
          <div>
            <label className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2 block">Model</label>
            <select
              value={model}
              onChange={e => setModel(e.target.value)}
              disabled={transforming}
              className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-4 py-2.5 text-sm text-gray-200 focus:outline-none focus:border-purple-500 transition-colors disabled:opacity-50"
            >
              {MODELS.map(m => (
                <option key={m.id} value={m.id}>
                  {m.label}{!m.supportsImage ? '  (text→image)' : ''}
                </option>
              ))}
            </select>
            <p className="text-[10px] text-gray-600 mt-1.5">
              {currentModel.supportsImage
                ? 'Source image is sent as a reference.'
                : 'Text-to-image only — source image is ignored.'}
            </p>
          </div>

          {/* Aspect ratio */}
          <div>
            <label className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2 block">Aspect ratio</label>
            <select
              value={aspectRatio}
              onChange={e => setAspectRatio(e.target.value as AspectRatio)}
              disabled={transforming}
              className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-4 py-2.5 text-sm text-gray-200 focus:outline-none focus:border-purple-500 transition-colors disabled:opacity-50"
            >
              {ASPECT_RATIOS.map(a => <option key={a} value={a}>{a}</option>)}
            </select>
          </div>

          {/* Prompt */}
          <div>
            <label className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-2 block">Transform Prompt</label>
            <textarea
              value={prompt}
              onChange={e => setPrompt(e.target.value)}
              placeholder="Describe the transformation...&#10;e.g. &quot;Make it a watercolor painting&quot; or &quot;Add a vintage film effect&quot;"
              rows={5}
              className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-4 py-3 text-sm text-gray-200 placeholder-gray-600 resize-none focus:outline-none focus:border-purple-500 transition-colors"
            />
          </div>

          {/* Selection */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-gray-500">{selected.size} of {images.length} selected</span>
              <button
                onClick={selected.size === images.length ? deselectAll : selectAll}
                className="text-xs text-purple-400 hover:text-purple-300"
              >
                {selected.size === images.length ? 'Deselect all' : 'Select all'}
              </button>
            </div>

            {/* Image selection thumbnails */}
            <div className="grid grid-cols-4 gap-1.5 max-h-64 overflow-y-auto pr-1">
              {images.map(img => (
                <button key={img.id} onClick={() => toggleSelect(img.id)}
                  className={`relative aspect-square rounded-lg overflow-hidden transition-all ${
                    selected.has(img.id)
                      ? 'ring-2 ring-purple-500'
                      : 'opacity-40 hover:opacity-70'
                  }`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={img.url} alt={img.label} className="w-full h-full object-cover" />
                </button>
              ))}
            </div>
          </div>

          {/* Transform button */}
          <button onClick={handleTransform}
            disabled={transforming || !prompt.trim() || selected.size === 0}
            className={`w-full py-3 rounded-xl text-sm font-semibold transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 ${
              transforming
                ? 'bg-purple-700 text-white'
                : 'bg-purple-600 hover:bg-purple-500 text-white'
            }`}>
            {transforming ? (
              <>
                <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                {progress.done}/{progress.total}…
              </>
            ) : (
              <>
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
                </svg>
                Transform with {currentModel.label}
              </>
            )}
          </button>

          {/* Download all button */}
          {results.length > 0 && (
            <button onClick={downloadAll}
              className="w-full py-3 rounded-xl text-sm font-semibold bg-green-600 hover:bg-green-500 text-white transition-colors flex items-center justify-center gap-2">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              Download All (ZIP)
            </button>
          )}

          {/* Progress */}
          {transforming && (
            <div className="space-y-2">
              <div className="w-full bg-[#2a2a2a] rounded-full h-1.5">
                <div className="h-1.5 rounded-full bg-purple-500 transition-all"
                  style={{ width: `${progress.total > 0 ? (progress.done / progress.total) * 100 : 0}%` }} />
              </div>
              {progress.current && (
                <p className="text-xs text-gray-500 truncate">
                  <span className="font-semibold text-purple-400">Transforming</span> {progress.current}
                </p>
              )}
            </div>
          )}
        </div>

        {/* Right panel — results grid */}
        <div className="flex-1 p-5 overflow-y-auto">
          {results.length === 0 && !transforming ? (
            <div className="flex items-center justify-center h-full min-h-[400px]">
              <div className="text-center">
                <div className="w-20 h-20 mx-auto rounded-2xl bg-[#1a1a1a] border border-[#2a2a2a] flex items-center justify-center mb-5">
                  <svg className="w-10 h-10 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
                  </svg>
                </div>
                <p className="text-gray-500 text-sm">Pick a model, enter a prompt, then click Transform</p>
                <p className="text-gray-600 text-xs mt-1">Before/after comparisons will appear here</p>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
              {results.map(r => (
                <div key={r.id} className="bg-[#161618] border border-[#2a2a2a] rounded-xl overflow-hidden">
                  {/* Before/After comparison */}
                  <div className="relative aspect-square cursor-pointer" onClick={() => setCompareId(compareId === r.id ? null : r.id)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.afterUrl} alt="After" className="w-full h-full object-contain"
                      style={{ backgroundImage: 'repeating-conic-gradient(#1a1a1a 0% 25%, #222 0% 50%)', backgroundSize: '16px 16px' }} />
                    <div className="absolute top-2 left-2 bg-black/60 backdrop-blur-sm text-[10px] text-gray-300 px-2 py-0.5 rounded-full">
                      After
                    </div>
                  </div>
                  {/* Info + download */}
                  <div className="px-3 py-2.5 flex items-center justify-between border-t border-[#2a2a2a]">
                    <div className="min-w-0">
                      <p className="text-xs text-gray-300 truncate">{r.label}</p>
                      <p className="text-[10px] text-gray-600">Transformed</p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button onClick={() => setCompareId(r.id)}
                        className="text-[10px] text-purple-400 hover:text-purple-300 px-2 py-1 rounded-md hover:bg-purple-500/10 transition-colors">
                        Compare
                      </button>
                      <button onClick={() => downloadOne(r)}
                        className="text-[10px] text-green-400 hover:text-green-300 px-2 py-1 rounded-md hover:bg-green-500/10 transition-colors">
                        Download
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* ══════════════ COMPARE MODAL ══════════════ */}
      {compareResult && (
        <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" onClick={() => setCompareId(null)}>
          <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-2xl max-w-5xl w-full max-h-[90vh] overflow-auto" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-6 py-4 border-b border-[#2a2a2a]">
              <h2 className="text-lg font-bold text-white">Before / After &mdash; {compareResult.label}</h2>
              <button onClick={() => setCompareId(null)} className="text-gray-500 hover:text-gray-300 text-2xl">&times;</button>
            </div>
            <div className="p-6 grid grid-cols-2 gap-6">
              <div>
                <p className="text-xs text-gray-500 mb-2 uppercase tracking-wide">Before</p>
                <div className="rounded-xl overflow-hidden bg-[#111] border border-[#2a2a2a]">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={compareResult.beforeUrl} alt="Before" className="w-full object-contain" />
                </div>
              </div>
              <div>
                <p className="text-xs text-gray-500 mb-2 uppercase tracking-wide">After</p>
                <div className="rounded-xl overflow-hidden border border-[#2a2a2a]"
                  style={{ backgroundImage: 'repeating-conic-gradient(#1a1a1a 0% 25%, #222 0% 50%)', backgroundSize: '16px 16px' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={compareResult.afterUrl} alt="After" className="w-full object-contain" />
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-3 px-6 py-4 border-t border-[#2a2a2a]">
              <button onClick={() => setCompareId(null)}
                className="px-4 py-2 rounded-lg text-sm text-gray-400 hover:text-white hover:bg-[#2a2a2a] transition-colors">
                Close
              </button>
              <button onClick={() => downloadOne(compareResult)}
                className="px-5 py-2 rounded-lg text-sm font-medium bg-green-600 hover:bg-green-500 text-white transition-colors">
                Download
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
