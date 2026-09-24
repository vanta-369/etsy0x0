'use client'

import { useState, useEffect, useRef } from 'react'
import { useParams, useRouter } from 'next/navigation'
import { toast }                from 'sonner'
import { dbLoadArray, dbGet }   from '@/lib/mockup-db'

interface DesignItem    { id: string; name: string; dataUrl: string }
interface CompositeItem { id: string; name: string; url: string }
interface InjectedItem  { name: string; dataUrl: string }
interface Listing {
  title: string; description: string; tags: string[]
  price_suggestion: string; primary_color: string; secondary_color: string
}
interface EtsyStatus {
  connected:       boolean
  shop_id?:        string
  shop_name?:      string
  etsy_user_id?:   string
  token_expired?:  boolean
}

function extractListingId(input: string): string | null {
  const trimmed = input.trim()
  if (/^\d{8,12}$/.test(trimmed)) return trimmed
  const match = trimmed.match(/etsy\.com\/listing\/(\d+)/i)
  return match ? match[1] : null
}

// ── Export helpers ────────────────────────────────────────────────────────────

function listingToTxt(name: string, l: Listing): string {
  return [
    `=== ${name} ===`,
    '',
    'TITLE:',
    l.title,
    '',
    `TAGS (${l.tags.length}):`,
    l.tags.join(', '),
    '',
    'DESCRIPTION:',
    l.description,
    '',
    `PRICE SUGGESTION: ${l.price_suggestion}`,
    `COLORS: ${l.primary_color} / ${l.secondary_color}`,
  ].join('\n')
}

function listingsToCSV(designs: DesignItem[], listings: Record<string, Listing>): string {
  const rows: string[][] = [
    ['Design', 'Title', 'Tags', 'Description', 'Price Suggestion', 'Primary Color', 'Secondary Color'],
  ]
  for (const d of designs) {
    const l = listings[d.id]
    if (!l) continue
    rows.push([
      d.name,
      l.title,
      l.tags.join(' | '),
      l.description.replace(/\n/g, ' '),
      l.price_suggestion,
      l.primary_color,
      l.secondary_color,
    ])
  }
  return rows.map(r => r.map(c => `"${c.replace(/"/g, '""')}"`).join(',')).join('\n')
}

function downloadText(content: string, filename: string) {
  const blob = new Blob([content], { type: 'text/plain' })
  const url  = URL.createObjectURL(blob)
  const a    = document.createElement('a'); a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

function downloadCSV(content: string, filename: string) {
  const blob = new Blob(['\uFEFF' + content], { type: 'text/csv;charset=utf-8;' })
  const url  = URL.createObjectURL(blob)
  const a    = document.createElement('a'); a.href = url; a.download = filename; a.click()
  URL.revokeObjectURL(url)
}

// ─────────────────────────────────────────────────────────────────────────────

export default function EtsyIntegrationPage() {
  const params    = useParams()
  const router    = useRouter()

  // ── Connection status ────────────────────────────────────────────────────
  const [etsyStatus, setEtsyStatus]       = useState<EtsyStatus | null>(null)
  const [statusLoading, setStatusLoading] = useState(true)

  // ── IDB data ─────────────────────────────────────────────────────────────
  const [designs, setDesigns]           = useState<DesignItem[]>([])
  const [composites, setComposites]     = useState<Record<string, CompositeItem[]>>({})
  const [injected, setInjected]         = useState<Record<string, InjectedItem[]>>({})
  const [listings, setListings]         = useState<Record<string, Listing>>({})
  const [mounted, setMounted]           = useState(false)

  // ── Shared upload config (set in Export tab, used in Push tab) ───────────
  const [selectedDesignIds, setSelectedDesignIds] = useState<Set<string>>(new Set())
  // 'original' = composites, 'injected' = keyword-injected versions
  const [mockupSource, setMockupSource]   = useState<'original' | 'injected'>('original')
  // Per-design ordered indices into the pool. undefined = all in default order
  const [mockupOrder, setMockupOrder]     = useState<Record<string, number[]>>({})
  // Extra mockups added manually per design (additional uploads)
  const [extraMockups, setExtraMockups]   = useState<Record<string, Array<{id: string; name: string; url: string}>>>({})
  // Extra digital download file (applies to all selected designs)
  const [digitalFile, setDigitalFile]     = useState<{ name: string; data: string } | null>(null)
  const digitalFileRef                    = useRef<HTMLInputElement>(null)
  // Per-design extra mockup upload refs (keyed by designId)
  const mockupUploadRef                   = useRef<HTMLInputElement>(null)
  const [mockupUploadTarget, setMockupUploadTarget] = useState<string | null>(null)

  // ── Push form ────────────────────────────────────────────────────────────
  const [urlInput, setUrlInput]           = useState('')
  const [updating, setUpdating]           = useState(false)
  const [batchProgress, setBatchProgress] = useState({ done: 0, total: 0 })
  const [results, setResults]             = useState<Array<{
    designId: string; designName: string
    url: string; original_id: string; copy_id: string; errors: string[]
  }>>([])

  // ── UI state ─────────────────────────────────────────────────────────────
  const [expandedId, setExpandedId]     = useState<string | null>(null)
  const [copied, setCopied]             = useState<string | null>(null)

  const parsedId = extractListingId(urlInput)

  useEffect(() => {
    setMounted(true)
    fetch('/api/etsy/status')
      .then(r => r.json())
      .then(d => setEtsyStatus(d))
      .catch(() => setEtsyStatus({ connected: false }))
      .finally(() => setStatusLoading(false))
    ;(async () => {
      const d  = await dbLoadArray<DesignItem>('designs')
      const c  = await dbGet<Record<string, CompositeItem[]>>('composites', '__all') ?? {}
      const inj = await dbGet<Record<string, InjectedItem[]>>('injected', '__all') ?? {}
      let l: Record<string, Listing> = {}
      try { l = JSON.parse(sessionStorage.getItem('etsycratch_listings') ?? '{}') } catch {}
      setDesigns(d); setComposites(c); setInjected(inj); setListings(l)
      if (d.length) setSelectedDesignIds(new Set(d.map(x => x.id)))
    })()
  }, [])

  const copyText = (text: string, key: string) => {
    navigator.clipboard.writeText(text)
    setCopied(key); setTimeout(() => setCopied(null), 2000)
    toast.success('Copied!')
  }

  // Build ordered mockup list for a design (source + order + extra manual mockups)
  const getOrderedMockups = (designId: string): Array<{ name: string; data: string }> => {
    const basePool = mockupSource === 'injected' && injected[designId]?.length
      ? injected[designId].map((item, i) => ({ name: item.name, url: item.dataUrl, id: `inj-${i}` }))
      : (composites[designId] ?? []).map(c => ({ name: c.name, url: c.url, id: c.id }))
    const order = mockupOrder[designId]
    const ordered = order
      ? order.filter(i => i < basePool.length).map(i => basePool[i])
      : basePool
    // Append any manually added extra mockups for this design
    const extras = (extraMockups[designId] ?? [])
    return [
      ...ordered.map(item => ({ name: item.name, data: item.url.split(',')[1] })),
      ...extras.map(item => ({ name: item.name, data: item.url.split(',')[1] })),
    ]
  }

  const handleBatchUpdate = async () => {
    if (!parsedId) { toast.error('Enter a valid Etsy listing URL or ID'); return }
    const queue = designs.filter(d => selectedDesignIds.has(d.id))
    if (!queue.length) { toast.error('Select at least one design'); return }
    setUpdating(true); setResults([]); setBatchProgress({ done: 0, total: queue.length })
    const newResults: typeof results = []
    for (const design of queue) {
      try {
        const mockupsPayload = getOrderedMockups(design.id)
        const res = await fetch('/api/etsy/update-listing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            listing_id:  parsedId,
            design_name: digitalFile ? digitalFile.name : design.name,
            design_data: digitalFile ? digitalFile.data : design.dataUrl.split(',')[1],
            composites:  mockupsPayload,
            listing:     listings[design.id] ?? null,
          }),
        })
        const data = await res.json()
        if (!res.ok) throw new Error(data.error ?? 'Failed')
        newResults.push({
          designId: design.id, designName: design.name,
          url: data.etsy_url, original_id: data.original_listing_id,
          copy_id: data.copy_listing_id, errors: data.errors ?? [],
        })
      } catch (err) {
        newResults.push({
          designId: design.id, designName: design.name,
          url: '', original_id: parsedId, copy_id: '',
          errors: [err instanceof Error ? err.message : 'Failed'],
        })
      }
      setBatchProgress(p => ({ ...p, done: p.done + 1 }))
      setResults([...newResults])
    }
    const ok = newResults.filter(r => r.copy_id).length
    toast.success(`${ok}/${queue.length} listing${ok !== 1 ? 's' : ''} created & published!`)
    setUpdating(false)
  }

  if (!mounted) return null

  // ── Connection gate ──────────────────────────────────────────────────────
  if (statusLoading) {
    return (
      <div className="min-h-screen bg-[#0f0f0f] flex items-center justify-center">
        <div className="flex items-center gap-3 text-gray-500 text-sm">
          <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
          </svg>
          Checking Etsy connection…
        </div>
      </div>
    )
  }

  if (!etsyStatus?.connected) {
    return (
      <div className="min-h-screen bg-[#0f0f0f] text-gray-100 flex flex-col">
        <div className="bg-[#131315] border-b border-[#2a2a2a] px-6 py-4 flex items-center gap-3">
          <button onClick={() => router.back()}
            className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-300 transition-colors">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>Back
          </button>
          <div className="w-8 h-8 rounded-lg bg-orange-500/20 border border-orange-500/30 flex items-center justify-center">
            <span className="text-orange-400 font-black text-sm">E</span>
          </div>
          <h1 className="text-base font-bold text-white">Etsy Listing Integration</h1>
        </div>
        <div className="flex-1 flex items-center justify-center p-8">
          <div className="max-w-md w-full space-y-6 text-center">
            <div className="w-16 h-16 rounded-2xl bg-orange-500/10 border border-orange-500/20 flex items-center justify-center mx-auto">
              <svg className="w-8 h-8 text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
              </svg>
            </div>
            <div>
              <h2 className="text-xl font-bold text-white mb-2">Connect Your Etsy Account</h2>
              <p className="text-sm text-gray-400 leading-relaxed">Connect your Etsy account to push listings and assets directly from this app.</p>
            </div>
            <div className="flex flex-col sm:flex-row gap-3 justify-center">
              <a href="/api/etsy/connect"
                className="flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-bold bg-orange-500 hover:bg-orange-400 text-black transition-colors">
                Connect with Etsy
              </a>
              <button onClick={() => router.push('/settings')}
                className="flex items-center justify-center gap-2 px-6 py-3 rounded-xl text-sm font-semibold bg-[#1e1e20] border border-[#333] text-gray-300 hover:border-[#555] transition-colors">
                Go to Settings
              </button>
            </div>
          </div>
        </div>
      </div>
    )
  }

  // ── Main page ────────────────────────────────────────────────────────────
  const listingsCount = designs.filter(d => listings[d.id]).length

  return (
    <div className="min-h-screen bg-[#0f0f0f] text-gray-100 flex flex-col">

      {/* Header */}
      <div className="bg-[#131315] border-b border-[#2a2a2a] px-6 py-4 flex items-center gap-4 shrink-0">
        <button onClick={() => router.back()}
          className="flex items-center gap-1.5 text-xs text-gray-500 hover:text-gray-300 transition-colors">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>Back
        </button>
        <div className="flex items-center gap-3">
          <div className="w-8 h-8 rounded-lg bg-orange-500/20 border border-orange-500/30 flex items-center justify-center">
            <span className="text-orange-400 font-black text-sm">E</span>
          </div>
          <div>
            <h1 className="text-base font-bold text-white">Etsy Integration</h1>
            <p className="text-xs text-gray-500">{designs.length} design{designs.length !== 1 ? 's' : ''} · {listingsCount} listing{listingsCount !== 1 ? 's' : ''} generated</p>
          </div>
        </div>
        {etsyStatus.token_expired ? (
          <a href="/api/etsy/connect"
            className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-red-500/10 border border-red-500/30 hover:bg-red-500/20 transition-colors">
            <div className="w-1.5 h-1.5 rounded-full bg-red-400" />
            <span className="text-xs text-red-400 font-medium">Token expired — Reconnect</span>
          </a>
        ) : (
          <div className="ml-auto flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-green-500/10 border border-green-500/30">
            <div className="w-1.5 h-1.5 rounded-full bg-green-400" />
            <span className="text-xs text-green-400 font-medium">{etsyStatus.shop_name ?? 'Connected'}</span>
          </div>
        )}
      </div>

      {/* Hidden inputs for file uploads */}
      <input ref={mockupUploadRef} type="file" accept="image/*" multiple className="hidden" onChange={e => {
        const files = e.target.files; if (!files || !mockupUploadTarget) return
        Array.from(files).forEach(file => {
          const reader = new FileReader()
          reader.onload = ev => {
            const url = ev.target?.result as string
            setExtraMockups(prev => ({
              ...prev,
              [mockupUploadTarget]: [...(prev[mockupUploadTarget] ?? []), { id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, ''), url }],
            }))
          }
          reader.readAsDataURL(file)
        })
        e.target.value = ''
      }} />

      <div className="flex-1 overflow-y-auto">

        <div className="max-w-4xl mx-auto px-6 py-6 space-y-4">

            {designs.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-20 gap-3 text-center">
                <p className="text-gray-400 font-medium">No designs found</p>
                <p className="text-gray-600 text-sm">Go to <strong className="text-teal-400">Mockups</strong> → Export Batch, then <strong className="text-purple-400">SEO &amp; Listings</strong> → Generate Listing</p>
              </div>
            ) : (
              <>
                {/* Template Listing URL */}
                <div className="p-4 rounded-xl bg-[#161618] border border-[#2a2a2a] space-y-2">
                  <div className="flex items-center gap-2">
                    <span className="w-5 h-5 rounded-full bg-orange-500/20 border border-orange-500/40 text-orange-400 text-[10px] font-bold flex items-center justify-center">1</span>
                    <h2 className="text-sm font-semibold text-white">Template Listing <span className="text-gray-500 font-normal">(original — will NOT be modified)</span></h2>
                  </div>
                  <input type="text" value={urlInput} onChange={e => setUrlInput(e.target.value)}
                    placeholder="https://www.etsy.com/listing/123456789/… or just 123456789"
                    className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-4 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-orange-500/50 transition-colors" />
                  {urlInput && (
                    <div className={`flex items-center gap-1.5 text-xs ${parsedId ? 'text-green-400' : 'text-red-400'}`}>
                      {parsedId
                        ? <><svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" /></svg>Listing ID: <span className="font-mono font-bold">{parsedId}</span></>
                        : <><svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>Could not extract listing ID</>
                      }
                    </div>
                  )}
                </div>

                {/* Global controls bar */}
                <div className="p-4 rounded-xl bg-[#161618] border border-[#2a2a2a] space-y-3">
                  <div className="flex items-center gap-3 flex-wrap">
                    <div className="flex-1 min-w-0">
                      <p className="text-sm font-semibold text-white">{listingsCount} listing{listingsCount !== 1 ? 's' : ''} ready · {designs.length} design{designs.length !== 1 ? 's' : ''}</p>
                      <p className="text-xs text-gray-500 mt-0.5">Configure mockups per design, then Create &amp; Publish to push to Etsy</p>
                    </div>
                    {/* Source toggle */}
                    <div className="flex items-center gap-1.5 shrink-0">
                      <span className="text-xs text-gray-500">Source:</span>
                      {(['original', 'injected'] as const).map(src => {
                        const hasInj = Object.values(injected).some(a => a.length > 0)
                        const disabled = src === 'injected' && !hasInj
                        return (
                          <button key={src} onClick={() => !disabled && setMockupSource(src)} disabled={disabled}
                            className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                              mockupSource === src
                                ? 'bg-orange-500/15 border-orange-500/50 text-orange-300'
                                : 'bg-[#1e1e20] border-[#333] text-gray-500 hover:text-gray-300 disabled:opacity-30 disabled:cursor-not-allowed'
                            }`}>
                            {src === 'original' ? 'Mockups' : `Injected${!hasInj ? ' (none)' : ''}`}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-wrap">
                    <button onClick={() => setSelectedDesignIds(new Set(designs.map(d => d.id)))}
                      className="text-[10px] text-orange-400 hover:text-orange-300 transition-colors">All</button>
                    <span className="text-[10px] text-gray-700">·</span>
                    <button onClick={() => setSelectedDesignIds(new Set())}
                      className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">None</button>
                    <span className="text-[10px] text-gray-500">{selectedDesignIds.size}/{designs.length} selected for upload</span>
                    <div className="flex-1" />
                    {listingsCount > 0 && <>
                      <button
                        onClick={() => { downloadCSV(listingsToCSV(designs, listings), 'etsy-listings.csv'); toast.success('CSV downloaded!') }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 transition-colors whitespace-nowrap">
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                        CSV
                      </button>
                      <button
                        onClick={() => {
                          const txt = designs.filter(d => listings[d.id]).map(d => listingToTxt(d.name, listings[d.id])).join('\n\n' + '='.repeat(60) + '\n\n')
                          downloadText(txt, 'etsy-listings.txt'); toast.success('TXT downloaded!')
                        }}
                        className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold bg-blue-500/10 border border-blue-500/30 text-blue-400 hover:bg-blue-500/20 transition-colors whitespace-nowrap">
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                        TXT
                      </button>
                    </>}
                    {updating && (
                      <div className="flex items-center gap-2 text-xs text-gray-400">
                        <svg className="w-3.5 h-3.5 animate-spin text-orange-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                        <span>{batchProgress.done}/{batchProgress.total}</span>
                        <div className="w-24 h-1.5 rounded-full bg-[#2a2a2a] overflow-hidden">
                          <div className="h-full bg-orange-500 transition-all" style={{ width: `${batchProgress.total ? batchProgress.done / batchProgress.total * 100 : 0}%` }} />
                        </div>
                      </div>
                    )}
                    <button
                      onClick={handleBatchUpdate}
                      disabled={updating || !parsedId || selectedDesignIds.size === 0}
                      title={!parsedId ? 'Enter a valid Etsy listing URL or ID above' : selectedDesignIds.size === 0 ? 'Select at least one design' : ''}
                      className="flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-orange-500 hover:bg-orange-400 text-black transition-colors disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap">
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-8l-4-4m0 0L8 8m4-4v12" /></svg>
                      {updating ? 'Publishing…' : `Create & Publish ${selectedDesignIds.size > 0 ? `(${selectedDesignIds.size})` : ''} → Etsy`}
                    </button>
                  </div>
                </div>

                {/* Digital Download File (global) */}
                <div className="p-3 rounded-xl bg-[#161618] border border-[#2a2a2a] flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-semibold text-white mb-0.5">Digital Download File <span className="text-gray-500 font-normal">(optional — replaces each design&apos;s own PNG as the download file)</span></p>
                    {digitalFile
                      ? <p className="text-xs text-green-400 truncate">{digitalFile.name}</p>
                      : <p className="text-[11px] text-gray-600">Not set — each design&apos;s own PNG will be used</p>
                    }
                  </div>
                  <button onClick={() => digitalFileRef.current?.click()}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold border transition-colors shrink-0 ${
                      digitalFile
                        ? 'bg-green-500/10 border-green-500/30 text-green-400 hover:bg-green-500/20'
                        : 'bg-[#1e1e20] border-[#333] text-gray-400 hover:border-[#555] hover:text-white'
                    }`}>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                    {digitalFile ? 'Replace' : 'Upload file'}
                  </button>
                  {digitalFile && (
                    <button onClick={() => setDigitalFile(null)} className="text-gray-600 hover:text-red-400 transition-colors shrink-0">
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  )}
                  <input ref={digitalFileRef} type="file" accept="image/*,.pdf" className="hidden" onChange={e => {
                    const file = e.target.files?.[0]; if (!file) return
                    const reader = new FileReader()
                    reader.onload = ev => {
                      const dataUrl = ev.target?.result as string
                      setDigitalFile({ name: file.name.replace(/\.[^.]+$/, ''), data: dataUrl.split(',')[1] })
                      toast.success(`Digital file "${file.name}" loaded`)
                    }
                    reader.readAsDataURL(file); e.target.value = ''
                  }} />
                </div>

                {/* Per-design cards */}
                <div className="space-y-3">
                  {designs.map(d => {
                    const l          = listings[d.id] ?? null
                    const isOpen     = expandedId === d.id
                    const isSelected = selectedDesignIds.has(d.id)
                    const isInj      = mockupSource === 'injected' && (injected[d.id]?.length ?? 0) > 0
                    const pool       = isInj
                      ? injected[d.id].map((item, i) => ({ id: `inj-${i}`, name: item.name, url: item.dataUrl }))
                      : (composites[d.id] ?? []).map(c => ({ id: c.id, name: c.name, url: c.url }))
                    const order      = mockupOrder[d.id] ?? pool.map((_, i) => i)
                    const validOrder = order.filter(i => i < pool.length)

                    const setOrder = (newOrder: number[]) =>
                      setMockupOrder(prev => ({ ...prev, [d.id]: newOrder }))
                    const moveUp = (pos: number) => {
                      if (pos === 0) return
                      const next = [...validOrder]; [next[pos-1], next[pos]] = [next[pos], next[pos-1]]; setOrder(next)
                    }
                    const moveDown = (pos: number) => {
                      if (pos === validOrder.length - 1) return
                      const next = [...validOrder]; [next[pos], next[pos+1]] = [next[pos+1], next[pos]]; setOrder(next)
                    }
                    const toggleMockup = (idx: number) => {
                      const newOrder = validOrder.includes(idx)
                        ? validOrder.filter(i => i !== idx)
                        : [...validOrder, idx]
                      setOrder(newOrder)
                    }

                    return (
                      <div key={d.id} className={`bg-[#161618] border rounded-2xl overflow-hidden transition-colors ${isSelected ? 'border-orange-500/30' : 'border-[#2a2a2a]'}`}>

                        {/* Card header */}
                        <div className="px-4 py-3 flex items-center gap-3">
                          <button
                            onClick={() => setSelectedDesignIds(prev => {
                              const next = new Set(prev); next.has(d.id) ? next.delete(d.id) : next.add(d.id); return next
                            })}
                            className={`w-5 h-5 rounded border-2 flex items-center justify-center shrink-0 transition-colors ${
                              isSelected ? 'bg-orange-500 border-orange-500' : 'border-[#555] hover:border-orange-400'
                            }`}>
                            {isSelected && <svg className="w-3 h-3 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
                          </button>
                          <div className="w-9 h-9 rounded-lg overflow-hidden border border-[#333] shrink-0"
                            style={{ background: 'repeating-conic-gradient(#1a1a1a 0% 25%,#222 0% 50%) 0 0/8px 8px' }}>
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={d.dataUrl} alt={d.name} className="w-full h-full object-contain" />
                          </div>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-semibold text-white truncate">{d.name}</p>
                            <p className="text-xs text-gray-500 mt-0.5">
                              {l ? <span className="text-green-400">Listing ready</span> : <span className="text-amber-400/70">No listing</span>}
                              {(composites[d.id]?.length ?? 0) > 0 && <span className="text-gray-600 ml-2">{composites[d.id].length} mockup{composites[d.id].length !== 1 ? 's' : ''}</span>}
                              {(injected[d.id]?.length ?? 0) > 0 && <span className="text-amber-400/60 ml-1">· {injected[d.id].length} injected</span>}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            {l && <>
                              <button onClick={() => { downloadText(listingToTxt(d.name, l), `${d.name}.txt`); toast.success('TXT downloaded!') }}
                                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-blue-500/10 border border-blue-500/30 text-blue-400 hover:bg-blue-500/20 transition-colors">
                                TXT
                              </button>
                              <button onClick={() => { downloadCSV(listingsToCSV([d], listings), `${d.name}.csv`); toast.success('CSV downloaded!') }}
                                className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-green-500/10 border border-green-500/30 text-green-400 hover:bg-green-500/20 transition-colors">
                                CSV
                              </button>
                            </>}
                            <button onClick={() => setExpandedId(isOpen ? null : d.id)}
                              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors">
                              {isOpen ? 'Hide' : 'Preview'}
                            </button>
                          </div>
                        </div>

                        {/* Mockup strip with ordering */}
                        {pool.length > 0 && (
                          <div className="px-4 pb-3 border-t border-[#1e1e1e] pt-2">
                            <div className="flex items-center gap-2 mb-2">
                              <span className={`text-[9px] uppercase tracking-wide font-semibold ${isInj ? 'text-amber-400/70' : 'text-gray-600'}`}>
                                {isInj ? 'Injected' : 'Mockups'} · {validOrder.length}/{pool.length} selected
                              </span>
                              <button onClick={() => setOrder(pool.map((_, i) => i))}
                                className="text-[9px] text-gray-600 hover:text-gray-400 transition-colors">Reset</button>
                              <div className="flex-1" />
                              <button
                                onClick={() => { setMockupUploadTarget(d.id); mockupUploadRef.current?.click() }}
                                className="flex items-center gap-1 px-2 py-1 rounded-lg text-[9px] font-semibold bg-[#1e1e20] border border-[#333] text-gray-400 hover:border-orange-500/40 hover:text-orange-300 transition-colors">
                                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                                Add mockups
                              </button>
                            </div>
                            <div className="flex gap-2 overflow-x-auto pb-1 items-end">
                              {pool.map((item, idx) => {
                                const pos      = validOrder.indexOf(idx)
                                const included = pos !== -1
                                return (
                                  <div key={item.id} className={`flex flex-col items-center gap-1 shrink-0 transition-opacity ${included ? '' : 'opacity-30'}`}>
                                    <div className="relative">
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img src={item.url} alt={item.name}
                                        className={`w-14 h-14 rounded-lg object-cover border-2 cursor-pointer transition-all ${included ? (isInj ? 'border-amber-500/60' : 'border-orange-500/60') : 'border-[#333]'}`}
                                        onClick={() => toggleMockup(idx)} />
                                      {included && (
                                        <span className={`absolute top-0.5 left-0.5 text-[7px] font-bold rounded px-1 ${isInj ? 'bg-amber-500/90 text-black' : 'bg-orange-500 text-black'}`}>
                                          {pos + 1}
                                        </span>
                                      )}
                                    </div>
                                    {included && (
                                      <div className="flex gap-0.5">
                                        <button onClick={() => moveUp(pos)} disabled={pos === 0}
                                          className="w-5 h-4 flex items-center justify-center text-[9px] bg-[#1e1e20] border border-[#333] rounded text-gray-500 hover:text-gray-200 disabled:opacity-30">↑</button>
                                        <button onClick={() => moveDown(pos)} disabled={pos === validOrder.length - 1}
                                          className="w-5 h-4 flex items-center justify-center text-[9px] bg-[#1e1e20] border border-[#333] rounded text-gray-500 hover:text-gray-200 disabled:opacity-30">↓</button>
                                      </div>
                                    )}
                                    <span className={`text-[7px] truncate max-w-[56px] ${isInj ? 'text-amber-500/50' : 'text-gray-600'}`}>{item.name}</span>
                                  </div>
                                )
                              })}
                              {/* Extra mockups */}
                              {(extraMockups[d.id] ?? []).length > 0 && (
                                <>
                                  <span className="text-[9px] text-purple-400/60 uppercase tracking-wide self-center shrink-0 mx-1">+Extra</span>
                                  {(extraMockups[d.id] ?? []).map(item => (
                                    <div key={item.id} className="flex flex-col items-center gap-1 shrink-0">
                                      <div className="relative group">
                                        {/* eslint-disable-next-line @next/next/no-img-element */}
                                        <img src={item.url} alt={item.name}
                                          className="w-14 h-14 rounded-lg object-cover border-2 border-purple-500/40" />
                                        <button
                                          onClick={() => setExtraMockups(prev => ({
                                            ...prev,
                                            [d.id]: (prev[d.id] ?? []).filter(m => m.id !== item.id)
                                          }))}
                                          className="absolute top-0.5 right-0.5 w-4 h-4 rounded-full bg-black/80 text-red-400 flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity text-[8px] font-bold">×</button>
                                      </div>
                                      <span className="text-[7px] text-purple-400/50 truncate max-w-[56px]">{item.name}</span>
                                    </div>
                                  ))}
                                </>
                              )}
                            </div>
                          </div>
                        )}

                        {/* No mockups — show Add button */}
                        {pool.length === 0 && (
                          <div className="px-4 pb-3 border-t border-[#1e1e1e] pt-2 flex items-center gap-2">
                            <span className="text-[10px] text-gray-600 italic flex-1">No mockups for this source</span>
                            <button
                              onClick={() => { setMockupUploadTarget(d.id); mockupUploadRef.current?.click() }}
                              className="flex items-center gap-1 px-2 py-1 rounded-lg text-[9px] font-semibold bg-[#1e1e20] border border-[#333] text-gray-400 hover:border-orange-500/40 hover:text-orange-300 transition-colors">
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                              Add mockups
                            </button>
                          </div>
                        )}

                        {/* Expanded listing preview */}
                        {isOpen && l && (
                          <div className="border-t border-[#2a2a2a] p-4 space-y-3">
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide">Title <span className="font-normal text-gray-600">({l.title.length}/140)</span></span>
                                <button onClick={() => copyText(l.title, `title-${d.id}`)} className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">
                                  {copied === `title-${d.id}` ? '✓ Copied' : 'Copy'}
                                </button>
                              </div>
                              <p className="text-xs text-gray-200 bg-[#0f0f0f] border border-[#222] rounded-lg px-3 py-2 leading-relaxed">{l.title}</p>
                            </div>
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide">Tags ({l.tags.length}/13)</span>
                                <button onClick={() => copyText(l.tags.join(', '), `tags-${d.id}`)} className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">
                                  {copied === `tags-${d.id}` ? '✓ Copied' : 'Copy all'}
                                </button>
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {l.tags.map((tag, i) => (
                                  <span key={i} onClick={() => copyText(tag, `tag-${d.id}-${i}`)}
                                    className="px-2 py-0.5 rounded-full bg-[#1e1e20] border border-[#333] text-[11px] text-gray-300 cursor-pointer hover:border-orange-500/50 hover:text-orange-300 transition-colors">
                                    {copied === `tag-${d.id}-${i}` ? '✓' : tag}
                                  </span>
                                ))}
                              </div>
                            </div>
                            <div>
                              <div className="flex items-center justify-between mb-1">
                                <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide">Description</span>
                                <button onClick={() => copyText(l.description, `desc-${d.id}`)} className="text-[10px] text-gray-500 hover:text-gray-300 transition-colors">
                                  {copied === `desc-${d.id}` ? '✓ Copied' : 'Copy'}
                                </button>
                              </div>
                              <textarea readOnly value={l.description} rows={5}
                                className="w-full text-xs text-gray-300 bg-[#0f0f0f] border border-[#222] rounded-lg px-3 py-2 resize-none focus:outline-none leading-relaxed" />
                            </div>
                            <div className="flex gap-3 text-xs">
                              <div className="bg-[#0f0f0f] border border-[#222] rounded-lg px-3 py-2 flex-1">
                                <span className="text-gray-500">Price: </span>
                                <span className="text-green-400 font-semibold">{l.price_suggestion}</span>
                              </div>
                              <div className="bg-[#0f0f0f] border border-[#222] rounded-lg px-3 py-2 flex-1">
                                <span className="text-gray-500">Colors: </span>
                                <span className="text-gray-300">{l.primary_color} / {l.secondary_color}</span>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )
                  })}
                </div>

                {/* Batch results */}
                {results.length > 0 && (
                  <div className="p-4 rounded-xl bg-[#161618] border border-[#2a2a2a] space-y-2">
                    <h2 className="text-sm font-semibold text-white mb-1">Results</h2>
                    {results.map(r => (
                      <div key={r.designId} className={`p-3 rounded-xl border space-y-1 ${r.copy_id ? 'bg-green-500/10 border-green-500/30' : 'bg-red-500/10 border-red-500/30'}`}>
                        <div className="flex items-center gap-2">
                          {r.copy_id
                            ? <svg className="w-3.5 h-3.5 text-green-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                            : <svg className="w-3.5 h-3.5 text-red-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2m7-2a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                          }
                          <span className="text-xs font-semibold text-gray-200 truncate flex-1">{r.designName}</span>
                          {r.url && (
                            <a href={r.url} target="_blank" rel="noopener noreferrer"
                              className="flex items-center gap-1 text-xs text-orange-400 hover:text-orange-300 transition-colors font-medium shrink-0">
                              View on Etsy
                              <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" /></svg>
                            </a>
                          )}
                        </div>
                        {r.copy_id && (
                          <div className="flex gap-3 flex-wrap text-[10px] text-gray-500 pl-5">
                            <span>Template: <span className="font-mono text-gray-400">{r.original_id}</span></span>
                            <span>·</span>
                            <span>Copy: <span className="font-mono text-orange-300">{r.copy_id}</span></span>
                          </div>
                        )}
                        {r.errors.length > 0 && r.errors.map((e, i) => (
                          <p key={i} className="text-[10px] text-red-300/70 pl-5">• {e}</p>
                        ))}
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
        </div>
      </div>
    </div>
  )
}
