'use client'

import { useState, useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { dbLoadArray, dbGet, dbSet, dbSaveArray } from '@/lib/mockup-db'

interface DesignItem    { id: string; name: string; dataUrl: string }
interface CompositeItem { id: string; name: string; url: string }
interface InjectedItem  { name: string; dataUrl: string }
interface Listing {
  title: string; description: string; tags: string[]
  price_suggestion: string; primary_color: string; secondary_color: string
}

// ─── Design card ─────────────────────────────────────────────────────────────

function DesignCard({
  design, composites, globalPrompt, listing, onListingGenerated, thumbSize,
  selected, onToggleSelect, injected, onSeoFromInjected,
}: {
  design: DesignItem
  composites: CompositeItem[]
  globalPrompt: string
  listing: Listing | null
  onListingGenerated: (l: Listing) => void
  thumbSize: number
  selected: boolean
  onToggleSelect: () => void
  injected: InjectedItem[]
  onSeoFromInjected: (dataUrl: string, name: string) => void
}) {
  const [listingPrompt, setListingPrompt]     = useState('')
  const [showListing, setShowListing]         = useState(false)
  const [generating, setGenerating]           = useState(false)
  const [copied, setCopied]                   = useState<string | null>(null)
  const [injectThumbSize, setInjectThumbSize] = useState(120)
  const txtImportRef = useRef<HTMLInputElement>(null)

  const parseTxtListing = (text: string): Listing | null => {
    try {
      const title = (text.match(/TITLE:\s*\n([\s\S]*?)(?=\n\n|\nTAGS)/i)?.[1] ?? '').trim()
      const tagsRaw = (text.match(/TAGS[^\n]*:\s*\n([\s\S]*?)(?=\n\n|\nDESCRIPTION)/i)?.[1] ?? '').trim()
      const desc = (text.match(/DESCRIPTION:\s*\n([\s\S]*?)(?=\n\nPRICE|\n\nCOLORS|$)/i)?.[1] ?? '').trim()
      const price = (text.match(/PRICE[^:]*:\s*(.+)/i)?.[1] ?? '').trim()
      const colors = (text.match(/COLORS:\s*(.+)/i)?.[1] ?? '').trim()
      const [primary_color = '', secondary_color = ''] = colors.split('/').map(s => s.trim())
      const tags = tagsRaw ? tagsRaw.split(',').map(t => t.trim()).filter(Boolean) : []
      if (!title) return null
      return { title, description: desc, tags, price_suggestion: price, primary_color, secondary_color }
    } catch { return null }
  }

  const handleTxtImport = (file: File) => {
    const reader = new FileReader()
    reader.onload = e => {
      const text = e.target?.result as string
      const parsed = parseTxtListing(text)
      if (!parsed) { toast.error('Could not parse listing TXT — check format'); return }
      onListingGenerated(parsed)
      setShowListing(true)
      toast.success('Listing imported from TXT!')
    }
    reader.readAsText(file)
  }

  const callGenerateListing = async (prompt: string, imageDataUrl?: string) => {
    setGenerating(true)
    try {
      const src = imageDataUrl ?? design.dataUrl
      const image = src.startsWith('data:') ? src.split(',')[1] : undefined
      const res = await fetch('/api/generate-listing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title: design.name, prompt: prompt || globalPrompt, image }),
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error)
      onListingGenerated(data.listing)
      setShowListing(true)
      toast.success('Listing generated!')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed')
    }
    setGenerating(false)
  }

  const downloadZip = async (items: { name: string; dataUrl: string }[], zipName: string) => {
    const { default: JSZip } = await import('jszip')
    const zip = new JSZip()
    for (const item of items) {
      const b64 = item.dataUrl.split(',')[1]
      if (b64) zip.file(`${item.name}.jpg`, Uint8Array.from(atob(b64), c => c.charCodeAt(0)))
    }
    const blob = await zip.generateAsync({ type: 'blob' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a'); a.href = url; a.download = zipName; a.click()
    URL.revokeObjectURL(url)
  }

  const downloadOriginal = async () => {
    const items: { name: string; dataUrl: string }[] = [
      { name: `${design.name}__design`, dataUrl: design.dataUrl },
      ...composites.map(c => ({ name: `${design.name}__${c.name}`, dataUrl: c.url })),
    ]
    await downloadZip(items, `${design.name}-original.zip`)
    toast.success('Original assets downloaded!')
  }

  const downloadInjected = async () => {
    await downloadZip(injected, `${design.name}-injected.zip`)
    toast.success('Injected results downloaded!')
  }

  const copy = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopied(key); setTimeout(() => setCopied(null), 2000)
  }

  return (
    <div className={`bg-[#161618] border rounded-2xl overflow-hidden transition-all ${
      selected ? 'border-teal-500/60 shadow-[0_0_0_2px_rgba(20,184,166,0.2)]' : 'border-[#2a2a2a]'
    }`}>

      {/* Header */}
      <div className="px-4 py-3 border-b border-[#2a2a2a] flex items-center gap-2 flex-wrap">
        {/* Selection checkbox */}
        <button onClick={onToggleSelect}
          className={`w-4 h-4 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${
            selected ? 'bg-teal-500 border-teal-500' : 'border-[#555] hover:border-teal-500'
          }`}>
          {selected && <svg className="w-2.5 h-2.5 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
        </button>

        <p className="text-sm font-semibold text-white truncate flex-1 min-w-0">{design.name}</p>

        {/* Listing toggle */}
        <button onClick={() => setShowListing(v => !v)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
            showListing ? 'bg-blue-500/20 border-blue-500/50 text-blue-300' : 'bg-blue-500/10 border-blue-500/30 text-blue-400 hover:bg-blue-500/20'
          }`}>
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          Listing{listing ? ' ✓' : ''}
        </button>
      </div>

      {/* ── Body: original assets + injected side by side ─────────────────── */}
      <div className={`flex divide-x divide-[#222] min-h-0`}>

        {/* ── Left: Original Assets ── */}
        <div className={injected.length > 0 ? 'flex-1 min-w-0' : 'w-full'}>
          {/* Sub-header */}
          <div className="px-4 pt-2.5 pb-1 flex items-center justify-between gap-2">
            <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide">Original Assets</span>
            {(composites.length > 0) && (
              <button onClick={downloadOriginal}
                className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors whitespace-nowrap">
                <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                Download Original
              </button>
            )}
          </div>

          {/* Scrollable thumbnails */}
          <div className="px-4 pb-3 flex gap-3 overflow-x-auto">
            {/* Design PNG */}
            <div className="shrink-0 flex flex-col items-center gap-1">
              <div className="rounded-xl overflow-hidden border border-[#333]"
                style={{ width: injectThumbSize, height: injectThumbSize, background: 'repeating-conic-gradient(#1a1a1a 0% 25%, #222 0% 50%) 0 0 / 8px 8px' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={design.dataUrl} alt={design.name} className="w-full h-full object-contain" />
              </div>
              <span className="text-[10px] text-purple-400 font-medium">Design PNG</span>
            </div>

            {composites.length === 0 ? (
              <div className="flex items-center px-2 text-xs text-gray-600 self-center italic">
                No mockups — run <strong className="text-teal-400 mx-1 not-italic">Export Batch</strong> first
              </div>
            ) : (
              composites.map((c, i) => (
                <div key={i} className="shrink-0 flex flex-col items-center gap-1">
                  <div className="rounded-xl overflow-hidden border border-[#333]" style={{ width: injectThumbSize, height: injectThumbSize }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={c.url} alt={c.name} className="w-full h-full object-cover" />
                  </div>
                  <span className="text-[10px] text-teal-400 font-medium truncate" style={{ maxWidth: injectThumbSize }}>{c.name}</span>
                </div>
              ))
            )}
          </div>
        </div>

        {/* ── Right: Injected Results ── */}
        {injected.length > 0 && (
          <div className="flex-1 min-w-0 bg-green-500/[0.03]">
            {/* Sub-header */}
            <div className="px-4 pt-2.5 pb-1 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <svg className="w-3 h-3 text-green-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <span className="text-[10px] font-semibold text-green-400 uppercase tracking-wide">Keywords Injected</span>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                {/* S / M / L zoom */}
                <div className="flex items-center bg-[#1a1a1c] border border-[#2a2a2a] rounded overflow-hidden">
                  {([['S', 80], ['M', 120], ['L', 180]] as [string, number][]).map(([label, size]) => (
                    <button key={label} onClick={() => setInjectThumbSize(size)}
                      className={`text-[9px] px-2 py-0.5 transition-colors font-medium ${
                        injectThumbSize === size ? 'bg-green-500/20 text-green-400' : 'text-gray-500 hover:text-gray-300'
                      }`}>{label}</button>
                  ))}
                </div>
                {/* Download all injected */}
                <button onClick={downloadInjected}
                  className="flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 transition-colors whitespace-nowrap">
                  <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                  Download Injected
                </button>
              </div>
            </div>

            {/* Scrollable thumbnails */}
            <div className="px-4 pb-3 flex gap-3 overflow-x-auto">
              {injected.map((img, i) => (
                <div key={i} className="shrink-0 flex flex-col items-center gap-1.5">
                  <div className="rounded-xl overflow-hidden border border-green-500/30 transition-all"
                    style={{ width: injectThumbSize, height: injectThumbSize }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={img.dataUrl} alt={img.name} className="w-full h-full object-cover" />
                  </div>
                  <span className="text-[9px] text-green-500/60 truncate" style={{ maxWidth: injectThumbSize }}>{img.name}</span>
                  <div className="flex gap-1">
                    <button onClick={() => downloadZip([img], `${img.name}.zip`)}
                      className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 transition-colors">
                      <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                      DL
                    </button>
                    <button onClick={() => onSeoFromInjected(img.dataUrl, img.name)}
                      className="flex items-center gap-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium bg-purple-500/10 border border-purple-500/30 text-purple-400 hover:bg-purple-500/20 transition-colors">
                      <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>
                      SEO
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* ── Listing panel ───────────────────────────────────────────────────── */}
      {showListing && (
        <div className="border-t border-[#2a2a2a] p-4 space-y-3">
          <div>
            <label className="text-xs font-medium text-gray-400 uppercase tracking-wide mb-1.5 block">
              Listing Prompt <span className="text-gray-600 normal-case font-normal">(optional override)</span>
            </label>
            <div className="flex gap-2">
              <textarea value={listingPrompt} onChange={e => setListingPrompt(e.target.value)}
                placeholder="e.g. 'Target: beer lovers, funny gift for dad, casual tone'"
                rows={2}
                className="flex-1 bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2 text-xs text-gray-200 placeholder-gray-600 resize-none focus:outline-none focus:border-purple-500 transition-colors"
              />
              <div className="flex flex-col gap-1.5 self-start">
                <button onClick={() => callGenerateListing(listingPrompt)} disabled={generating}
                  className="px-4 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-500 text-white transition-colors disabled:opacity-50 whitespace-nowrap">
                  {generating ? '…' : 'Generate'}
                </button>
                <button onClick={() => txtImportRef.current?.click()}
                  className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors whitespace-nowrap">
                  Import TXT
                </button>
                <input ref={txtImportRef} type="file" accept=".txt,text/plain" className="hidden"
                  onChange={e => { const f = e.target.files?.[0]; if (f) handleTxtImport(f); e.target.value = '' }} />
              </div>
            </div>
          </div>

          {listing && (
            <div className="space-y-3">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Title</span>
                  <button onClick={() => copy(listing.title, 'title')} className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">
                    {copied === 'title' ? '✓ Copied' : 'Copy'}
                  </button>
                </div>
                <p className="text-xs text-gray-200 bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg px-3 py-2">{listing.title}</p>
                <p className="text-[10px] text-gray-600 mt-0.5">{listing.title.length}/140 chars</p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Tags ({listing.tags.length}/13)</span>
                  <button onClick={() => copy(listing.tags.join(', '), 'tags')} className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">
                    {copied === 'tags' ? '✓ Copied' : 'Copy all'}
                  </button>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {listing.tags.map((tag, i) => (
                    <span key={i} onClick={() => copy(tag, `tag-${i}`)}
                      className="px-2 py-0.5 rounded-full bg-[#1e1e20] border border-[#333] text-[11px] text-gray-300 cursor-pointer hover:border-purple-500/50 hover:text-purple-300 transition-colors">
                      {copied === `tag-${i}` ? '✓' : tag}
                    </span>
                  ))}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-xs font-semibold text-gray-400 uppercase tracking-wide">Description</span>
                  <button onClick={() => copy(listing.description, 'desc')} className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">
                    {copied === 'desc' ? '✓ Copied' : 'Copy'}
                  </button>
                </div>
                <textarea readOnly value={listing.description} rows={5}
                  className="w-full text-xs text-gray-300 bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg px-3 py-2 resize-none focus:outline-none leading-relaxed" />
              </div>

              <div className="flex gap-3 text-xs">
                <div className="bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg px-3 py-2 flex-1">
                  <span className="text-gray-500">Price: </span>
                  <span className="text-green-400 font-semibold">{listing.price_suggestion}</span>
                </div>
                <div className="bg-[#0f0f0f] border border-[#2a2a2a] rounded-lg px-3 py-2 flex-1">
                  <span className="text-gray-500">Colors: </span>
                  <span className="text-gray-300">{listing.primary_color} / {listing.secondary_color}</span>
                </div>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}

// ─── Main embed ───────────────────────────────────────────────────────────────

export default function SeoListingEmbed() {
  const [designs, setDesigns]           = useState<DesignItem[]>([])
  const [composites, setComposites]     = useState<Record<string, CompositeItem[]>>({})
  const [listings, setListings]         = useState<Record<string, Listing>>({})
  const [globalPrompt, setGlobalPrompt]   = useState('')
  const [savedPrompts, setSavedPrompts]   = useState<Record<string, string>>({})
  const [showPromptMenu, setShowPromptMenu] = useState(false)
  const [savingPromptName, setSavingPromptName] = useState('')
  const [showSavePromptInput, setShowSavePromptInput] = useState(false)
  const [mounted, setMounted]           = useState(false)
  const [cols, setCols]                 = useState(1)
  const [generatingAll, setGeneratingAll] = useState(false)
  const [downloadingAll, setDownloadingAll] = useState(false)

  // ── Injection state ──────────────────────────────────────────────────────
  const [selectedIds, setSelectedIds]     = useState<Set<string>>(new Set())
  const [injectKeywords, setInjectKeywords] = useState('')
  const [injecting, setInjecting]         = useState(false)
  const [injectProgress, setInjectProgress] = useState({ done: 0, total: 0 })
  // injectedResults[designId] = array of processed composite images
  const [injectedResults, setInjectedResults] = useState<Record<string, InjectedItem[]>>({})

  useEffect(() => {
    setMounted(true)
    try {
      const stored = JSON.parse(localStorage.getItem('etsycratch_prompts') ?? '{}')
      if (typeof stored === 'object') setSavedPrompts(stored)
    } catch {}
    ;(async () => {
      const d = await dbLoadArray<DesignItem>('designs')
      const c = await dbGet<Record<string, CompositeItem[]>>('composites', '__all') ?? {}
      const exportedIds = await dbGet<string[]>('composites', '__exportedIds') ?? null

      // Show designs that were explicitly exported (have composites + were selected).
      const realDesigns = exportedIds
        ? d.filter(x => exportedIds.includes(x.id))
        : d.filter(x => (c[x.id]?.length ?? 0) > 0)

      // Bundle-mode exports key all composites under a single `bundle` entry
      // — every mockup in the batch becomes one of its photos. Surface it as
      // ONE synthetic "design" so SEO renders it as a single Etsy listing
      // with multiple images (rather than a separate row per mockup).
      const synthetic: DesignItem[] = []
      if (c.bundle && c.bundle.length > 0) {
        synthetic.push({
          id: 'bundle',
          name: `Bundle (${c.bundle.length} mockup${c.bundle.length !== 1 ? 's' : ''})`,
          dataUrl: c.bundle[0]?.url ?? '',
        })
      }
      // Legacy: previous builds may have keyed by `mockup-<id>`. Still surface
      // those individually so old exports don't disappear after the upgrade.
      for (const k of Object.keys(c)) {
        if (k === 'bundle' || !k.startsWith('mockup-')) continue
        if (!c[k]?.length) continue
        synthetic.push({
          id: k,
          name: c[k][0]?.name ?? k.replace(/^mockup-/, ''),
          dataUrl: c[k][0]?.url ?? '',
        })
      }

      setDesigns([...realDesigns, ...synthetic])
      setComposites(c)
    })()
  }, [])

  const saveCurrentPrompt = () => {
    const text = globalPrompt.trim()
    if (!text) { toast.error('Prompt is empty'); return }
    setShowSavePromptInput(true)
    setSavingPromptName('')
  }

  const confirmSavePrompt = () => {
    const text = globalPrompt.trim()
    const name = savingPromptName.trim() || `Prompt ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`
    const next = { ...savedPrompts, [name]: text }
    setSavedPrompts(next)
    try { localStorage.setItem('etsycratch_prompts', JSON.stringify(next)) } catch {}
    setShowSavePromptInput(false)
    setSavingPromptName('')
    toast.success(`Prompt "${name}" saved!`)
  }

  const deletePrompt = (key: string) => {
    const next = { ...savedPrompts }
    delete next[key]
    setSavedPrompts(next)
    try { localStorage.setItem('etsycratch_prompts', JSON.stringify(next)) } catch {}
  }

  // ── Selection helpers ────────────────────────────────────────────────────
  const toggleSelect = (id: string) =>
    setSelectedIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })

  const selectAll   = () => setSelectedIds(new Set(designs.map(d => d.id)))
  const deselectAll = () => setSelectedIds(new Set())

  // ── Inject keywords into composites of selected designs ──────────────────
  const handleInject = async () => {
    const kw = injectKeywords.trim()
    if (!kw) { toast.error('Enter keywords first'); return }
    if (!selectedIds.size) { toast.error('Select at least one design'); return }

    const keywords = kw.split('\n').flatMap(l => l.split(',')).map(k => k.trim()).filter(Boolean)
    const targetDesigns = designs.filter(d => selectedIds.has(d.id))

    setInjecting(true)
    setInjectProgress({ done: 0, total: targetDesigns.length })
    const newResults: Record<string, InjectedItem[]> = {}

    for (const design of targetDesigns) {
      const comps = composites[design.id] ?? []
      if (!comps.length) {
        toast.error(`${design.name}: no mockups — run Export Batch first`)
        setInjectProgress(p => ({ ...p, done: p.done + 1 }))
        continue
      }
      try {
        const res = await fetch('/api/inject-keywords', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            images: comps.map(c => ({ name: `${design.name}__${c.name}`, dataUrl: c.url })),
            keywords,
          }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error)
        newResults[design.id] = data.results as InjectedItem[]
        if (data.errors?.length) {
          data.errors.forEach((e: string) => console.warn('[inject]', e))
        }
      } catch (err) {
        toast.error(`${design.name}: ${err instanceof Error ? err.message : 'failed'}`)
      }
      setInjectProgress(p => ({ ...p, done: p.done + 1 }))
    }

    setInjectedResults(prev => {
      const merged = { ...prev, ...newResults }
      dbSet('injected', '__all', merged).catch(() => {})
      return merged
    })
    const total = Object.values(newResults).reduce((s, arr) => s + arr.length, 0)
    if (total) toast.success(`Keywords injected into ${total} mockup${total !== 1 ? 's' : ''}!`)
    setInjecting(false)
  }

  // ── Global generate all ──────────────────────────────────────────────────
  const generateAll = async () => {
    if (!designs.length) return
    setGeneratingAll(true)
    let ok = 0
    for (const design of designs) {
      try {
        const image = design.dataUrl.startsWith('data:') ? design.dataUrl.split(',')[1] : undefined
        const res = await fetch('/api/generate-listing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ title: design.name, prompt: globalPrompt, image }),
        })
        const data = await res.json()
        if (res.ok) {
            setListings(prev => {
              const next = { ...prev, [design.id]: data.listing }
              try { sessionStorage.setItem('etsycratch_listings', JSON.stringify(next)) } catch {}
              return next
            })
            ok++
          }
        else toast.error(`${design.name}: ${data.error}`)
      } catch (err) {
        toast.error(`${design.name}: ${err instanceof Error ? err.message : 'failed'}`)
      }
    }
    if (ok) toast.success(`Generated ${ok}/${designs.length} listings!`)
    setGeneratingAll(false)
  }

  // ── Download all ─────────────────────────────────────────────────────────
  const downloadAll = async () => {
    if (!designs.length) { toast.error('No designs'); return }
    setDownloadingAll(true)
    try {
      const { default: JSZip } = await import('jszip')
      const zip = new JSZip()
      for (const design of designs) {
        const b64 = design.dataUrl.split(',')[1]
        if (b64) zip.file(`designs/${design.name}.png`, Uint8Array.from(atob(b64), c => c.charCodeAt(0)))
        for (const c of composites[design.id] ?? []) {
          const cb64 = c.url.split(',')[1]
          if (cb64) zip.file(`mockups/${design.name}__${c.name}.jpg`, Uint8Array.from(atob(cb64), ch => ch.charCodeAt(0)))
        }
        for (const img of injectedResults[design.id] ?? []) {
          const ib64 = img.dataUrl.split(',')[1]
          if (ib64) zip.file(`injected/${img.name}.jpg`, Uint8Array.from(atob(ib64), ch => ch.charCodeAt(0)))
        }
        const listing = listings[design.id]
        if (listing) {
          zip.file(`listings/${design.name}.txt`,
            `TITLE:\n${listing.title}\n\nTAGS:\n${listing.tags.join(', ')}\n\nDESCRIPTION:\n${listing.description}\n\nPRICE: ${listing.price_suggestion}\nCOLORS: ${listing.primary_color} / ${listing.secondary_color}`)
        }
      }
      const blob = await zip.generateAsync({ type: 'blob' })
      const url  = URL.createObjectURL(blob)
      const a = document.createElement('a'); a.href = url; a.download = 'seo-export.zip'; a.click()
      URL.revokeObjectURL(url)
      toast.success('Downloaded!')
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Download failed') }
    setDownloadingAll(false)
  }

  // ── Clear all ────────────────────────────────────────────────────────────
  const clearAll = async () => {
    setDesigns([]); setComposites({}); setListings({}); setInjectedResults({}); setSelectedIds(new Set())
    await Promise.all([
      dbSaveArray('designs', []),
      dbSaveArray('mockups', []),
      dbSet('placements', '__all', {}),
      dbSet('composites', '__all', {}),
      dbSet('composites', '__exportedIds', []),
      dbSet('injected', '__all', {}),
    ])
    toast.success('Cleared all')
  }

  const thumbSize = cols === 1 ? 144 : cols === 2 ? 112 : 88

  if (!mounted) return null

  return (
    <div className="flex-1 flex flex-col overflow-hidden">

      {/* ── Main toolbar ──────────────────────────────────────────────────── */}
      <div className="bg-[#131315] border-b border-[#2a2a2a] px-5 py-2.5 flex items-center gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-2 shrink-0">
          <div className="w-2 h-2 rounded-full bg-purple-500" />
          <span className="text-sm font-semibold text-white">SEO &amp; Listings</span>
          <span className="text-xs text-gray-500">/ {designs.length} design{designs.length !== 1 ? 's' : ''}</span>
        </div>

        <div className="flex-1 min-w-[160px] flex flex-col gap-1 relative">
          <div className="flex items-center gap-1">
            <input type="text" value={globalPrompt} onChange={e => setGlobalPrompt(e.target.value)}
              placeholder="Global listing prompt for all designs (optional)…"
              className="flex-1 bg-[#0f0f0f] border border-[#333] rounded-lg px-3 py-1.5 text-xs text-gray-300 placeholder-gray-600 focus:outline-none focus:border-purple-500 transition-colors" />
            {/* Save prompt */}
            <button onClick={saveCurrentPrompt} title="Save prompt"
              className="p-1.5 rounded-lg bg-[#1e1e20] border border-[#333] text-gray-500 hover:text-purple-400 hover:border-purple-500/40 transition-colors shrink-0">
              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2V9a2 2 0 00-2-2h-3m-1 4l-3 3m0 0l-3-3m3 3V4" /></svg>
            </button>
            {/* Load saved prompts */}
            {Object.keys(savedPrompts).length > 0 && (
              <div className="relative shrink-0">
                <button onClick={() => setShowPromptMenu(v => !v)} title="Load saved prompt"
                  className="p-1.5 rounded-lg bg-[#1e1e20] border border-[#333] text-gray-500 hover:text-purple-400 hover:border-purple-500/40 transition-colors">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" /></svg>
                </button>
                {showPromptMenu && (
                  <div className="absolute right-0 top-full mt-1 z-50 bg-[#1a1a1c] border border-[#333] rounded-xl shadow-xl min-w-[240px] overflow-hidden">
                    {Object.entries(savedPrompts).map(([key, val]) => (
                      <div key={key} className="flex items-center gap-1 px-3 py-2 hover:bg-[#252528] group">
                        <button onClick={() => { setGlobalPrompt(val); setShowPromptMenu(false) }}
                          className="flex-1 text-left text-xs text-gray-300 truncate" title={val}>{key}</button>
                        <button onClick={() => deletePrompt(key)}
                          className="text-gray-600 hover:text-red-400 transition-colors opacity-0 group-hover:opacity-100 shrink-0">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
          {/* Named prompt save input */}
          {showSavePromptInput && (
            <div className="flex items-center gap-1">
              <input type="text" value={savingPromptName} onChange={e => setSavingPromptName(e.target.value)}
                onKeyDown={e => { if (e.key === 'Enter') confirmSavePrompt(); if (e.key === 'Escape') setShowSavePromptInput(false) }}
                placeholder="Prompt name (e.g. Beer lovers, casual tone)…"
                autoFocus
                className="flex-1 bg-[#0f0f0f] border border-purple-500/50 rounded-lg px-3 py-1 text-xs text-gray-200 placeholder-gray-600 focus:outline-none" />
              <button onClick={confirmSavePrompt}
                className="px-2.5 py-1 rounded-lg text-xs font-bold bg-purple-500/20 border border-purple-500/40 text-purple-300 hover:bg-purple-500/30 transition-colors whitespace-nowrap">Save</button>
              <button onClick={() => setShowSavePromptInput(false)}
                className="px-2 py-1 rounded-lg text-xs text-gray-500 hover:text-gray-300 transition-colors">✕</button>
            </div>
          )}
        </div>

        <button onClick={generateAll} disabled={generatingAll || !designs.length}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-purple-500/10 border border-purple-500/30 text-purple-400 hover:bg-purple-500/20 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0">
          {generatingAll
            ? <><svg className="w-3 h-3 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>Generating…</>
            : <><svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>Generate Listing</>
          }
        </button>

        <button onClick={downloadAll} disabled={downloadingAll || !designs.length}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 transition-colors disabled:opacity-40 whitespace-nowrap shrink-0">
          {downloadingAll
            ? <><svg className="w-3 h-3 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>Preparing…</>
            : <><svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>Download All</>
          }
        </button>

        <button onClick={clearAll}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition-colors whitespace-nowrap shrink-0">
          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
          Clear All
        </button>

        {/* Zoom (columns) */}
        <div className="flex items-center gap-1 bg-[#1e1e20] border border-[#333] rounded-lg px-1 py-0.5 shrink-0">
          <button onClick={() => setCols(c => Math.max(1, c - 1))}
            className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-white transition-colors text-sm font-bold">−</button>
          <span className="text-xs text-gray-400 tabular-nums w-8 text-center">{cols === 1 ? '1 col' : `${cols} cols`}</span>
          <button onClick={() => setCols(c => Math.min(3, c + 1))}
            className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-white transition-colors text-sm font-bold">+</button>
        </div>
      </div>

      {/* ── Keyword injection bar ────────────────────────────────────────── */}
      {designs.length > 0 && (
        <div className="bg-[#0f0f11] border-b border-[#2a2a2a] px-5 py-2.5 flex items-start gap-3 shrink-0">
          {/* Inject icon */}
          <div className="flex items-center gap-1.5 shrink-0 pt-1">
            <svg className="w-3.5 h-3.5 text-amber-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
            </svg>
            <span className="text-xs font-semibold text-amber-400 whitespace-nowrap">Keyword Inject</span>
          </div>

          {/* Keywords textarea */}
          <textarea
            value={injectKeywords}
            onChange={e => setInjectKeywords(e.target.value)}
            placeholder={"Keywords to inject into selected design mockups (one per line or comma-separated):\ne.g. Leather laptop backpack, Christmas gift, Personalized daypack"}
            rows={2}
            className="flex-1 bg-[#161618] border border-[#333] rounded-lg px-3 py-2 text-xs text-gray-200 placeholder-gray-600 resize-none focus:outline-none focus:border-amber-500/50 transition-colors font-mono"
          />

          {/* Selection controls + Inject button */}
          <div className="flex flex-col gap-1.5 shrink-0">
            <div className="flex items-center gap-1.5">
              <button onClick={selectAll}
                className="px-2 py-1 rounded text-[10px] font-medium bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors whitespace-nowrap">
                Select All
              </button>
              <button onClick={deselectAll}
                className="px-2 py-1 rounded text-[10px] font-medium bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors whitespace-nowrap">
                None
              </button>
              {selectedIds.size > 0 && (
                <span className="text-[10px] text-teal-400 font-medium whitespace-nowrap">
                  {selectedIds.size} selected
                </span>
              )}
            </div>

            <button onClick={handleInject} disabled={injecting || !selectedIds.size || !injectKeywords.trim()}
              className="flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold bg-amber-500/10 border border-amber-500/30 text-amber-400 hover:bg-amber-500/20 transition-colors disabled:opacity-40 whitespace-nowrap">
              {injecting ? (
                <><svg className="w-3 h-3 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>{injectProgress.done}/{injectProgress.total}</>
              ) : (
                <><svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" /></svg>Inject Into Selected</>
              )}
            </button>
          </div>
        </div>
      )}

      {/* ── Cards grid ──────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto p-5">
        {designs.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full gap-3 text-center">
            <svg className="w-12 h-12 text-gray-700" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
            </svg>
            <p className="text-gray-400 font-medium">No designs yet</p>
            <p className="text-gray-600 text-sm">Go to <strong className="text-teal-400">Mockups</strong> tab → Add Designs → Export Batch</p>
          </div>
        ) : (
          <div className={cols === 1 ? 'space-y-5' : cols === 2 ? 'grid grid-cols-2 gap-4 items-start' : 'grid grid-cols-3 gap-3 items-start'}>
            {designs.map(design => (
              <DesignCard
                key={design.id}
                design={design}
                composites={composites[design.id] ?? []}
                globalPrompt={globalPrompt}
                listing={listings[design.id] ?? null}
                onListingGenerated={l => setListings(prev => {
                const next = { ...prev, [design.id]: l }
                try { sessionStorage.setItem('etsycratch_listings', JSON.stringify(next)) } catch {}
                return next
              })}
                thumbSize={thumbSize}
                selected={selectedIds.has(design.id)}
                onToggleSelect={() => toggleSelect(design.id)}
                injected={injectedResults[design.id] ?? []}
                onSeoFromInjected={(dataUrl, name) => {
                  // Trigger listing generation using the injected image for visual analysis
                  const image = dataUrl.startsWith('data:') ? dataUrl.split(',')[1] : undefined
                  fetch('/api/generate-listing', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ title: name, prompt: globalPrompt, image }),
                  })
                    .then(r => r.json())
                    .then(data => {
                      if (data.listing) {
                        setListings(prev => ({ ...prev, [design.id]: data.listing }))
                        toast.success('SEO listing generated from injected mockup!')
                      } else {
                        toast.error(data.error ?? 'Failed')
                      }
                    })
                    .catch(err => toast.error(err.message))
                }}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
