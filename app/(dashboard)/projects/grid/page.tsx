'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

// Pick the right proxy for an image URL.
//   • data: URIs and already-proxied URLs pass through unchanged.
//   • Amazon CDN URLs use composite paths with pipe characters (%7C) that
//     weserv mishandles, so keep them on the local /api/proxy-image route.
//   • Everything else goes through weserv to bypass Cloudflare hotlink
//     protection and add CORS headers.
function weservUrl(url: string): string {
  if (/^data:image\//i.test(url)) return url
  if (url.startsWith('/api/proxy-image?') || url.startsWith('https://images.weserv.nl/')) return url
  // Public Google / Bing thumbnail caches — load directly, no proxy needed.
  if (/\b(?:encrypted-tbn\d?\.gstatic\.com|lh\d\.googleusercontent\.com|tse\d?\.mm\.bing\.net)\b/i.test(url)) {
    return url
  }
  // Amazon CDN composites need the local proxy for header / encoding reasons.
  if (/(?:^|\/\/)(?:m\.media-amazon|images-(?:na\.)?ssl-images-amazon)\.com\//i.test(url)) {
    return `/api/proxy-image?url=${encodeURIComponent(url)}`
  }
  return `https://images.weserv.nl/?url=${encodeURIComponent(url.replace(/^https?:\/\//i, ''))}`
}

// ─── Types ───────────────────────────────────────────────────────────────────

type ItemStatus = 'pending' | 'loading' | 'loaded' | 'failed'
type FilterTab = 'all' | 'loaded' | 'loading' | 'failed'

interface GridItem {
  id: string
  url: string
  imageUrl: string | null
  status: ItemStatus
  error: string | null
  title: string
}

interface CropRect {
  x: number  // left %
  y: number  // top %
  w: number  // width %
  h: number  // height %
}

interface DragState {
  startX: number
  startY: number
  currentX: number
  currentY: number
  active: boolean
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Extract product title from URL.
 * Format: https://host/@1/@2/TITLE/  →  title after 2nd path segment
 * Dashes replaced with spaces.
 */
function titleFromUrl(url: string): string {
  try {
    const { pathname } = new URL(url)
    const segs = pathname.split('/').filter(Boolean)
    // segments: [0]=@1, [1]=@2, [2]=TITLE ...or [0]=@2, [1]=TITLE
    // Try index 1 first (most common: /category/product-name/), then 0
    const raw = segs.length >= 2 ? segs[1] : segs[0] ?? ''
    return raw.replace(/-/g, ' ')
  } catch {
    return url
  }
}

function googleImageUrl(title: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(title)}&tbm=isch&tbs=qdr:d`
}

const CROP_STORAGE_KEY = 'etsycratch_crop'

function loadCrop(): CropRect | null {
  try { return JSON.parse(localStorage.getItem(CROP_STORAGE_KEY) ?? 'null') } catch { return null }
}

function saveCrop(crop: CropRect | null) {
  if (crop) localStorage.setItem(CROP_STORAGE_KEY, JSON.stringify(crop))
  else localStorage.removeItem(CROP_STORAGE_KEY)
}

// ─── Crop overlay drawn on a card ─────────────────────────────────────────────

function CropOverlay({ crop }: { crop: CropRect }) {
  return (
    <div
      className="absolute pointer-events-none z-20"
      style={{
        left: `${crop.x}%`,
        top: `${crop.y}%`,
        width: `${crop.w}%`,
        height: `${crop.h}%`,
        border: '2px solid #60a5fa',
        boxShadow: '0 0 0 1px rgba(96,165,250,0.3)',
        background: 'rgba(96,165,250,0.05)',
      }}
    >
      {/* corner handles */}
      {[[-1,-1],[1,-1],[-1,1],[1,1]].map(([sx,sy],i) => (
        <div key={i} className="absolute w-2.5 h-2.5 bg-blue-400 rounded-sm"
          style={{
            left: sx < 0 ? -4 : 'auto', right: sx > 0 ? -4 : 'auto',
            top: sy < 0 ? -4 : 'auto', bottom: sy > 0 ? -4 : 'auto',
          }} />
      ))}
    </div>
  )
}

// ─── Card ────────────────────────────────────────────────────────────────────

function DesignCard({
  item,
  selected,
  onToggle,
  crop,
  cropMode,
  onCropDrawn,
}: {
  item: GridItem
  selected: boolean
  onToggle: () => void
  crop: CropRect | null
  cropMode: boolean
  onCropDrawn: (crop: CropRect) => void
}) {
  const imgRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<DragState>({ startX: 0, startY: 0, currentX: 0, currentY: 0, active: false })
  const [liveCrop, setLiveCrop] = useState<CropRect | null>(null)

  const rectFromDrag = useCallback((d: DragState, el: HTMLDivElement): CropRect => {
    const { left, top, width, height } = el.getBoundingClientRect()
    const x1 = Math.max(0, Math.min(d.startX, d.currentX) - left) / width * 100
    const y1 = Math.max(0, Math.min(d.startY, d.currentY) - top) / height * 100
    const x2 = Math.min(width, Math.max(d.startX, d.currentX) - left) / width * 100
    const y2 = Math.min(height, Math.max(d.startY, d.currentY) - top) / height * 100
    return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 }
  }, [])

  const onMouseDown = (e: React.MouseEvent) => {
    if (!cropMode || !imgRef.current) return
    e.preventDefault()
    dragRef.current = { startX: e.clientX, startY: e.clientY, currentX: e.clientX, currentY: e.clientY, active: true }
    setLiveCrop(null)
  }

  const onMouseMove = (e: React.MouseEvent) => {
    if (!cropMode || !dragRef.current.active || !imgRef.current) return
    dragRef.current.currentX = e.clientX
    dragRef.current.currentY = e.clientY
    setLiveCrop(rectFromDrag(dragRef.current, imgRef.current))
  }

  const onMouseUp = (e: React.MouseEvent) => {
    if (!cropMode || !dragRef.current.active || !imgRef.current) return
    dragRef.current.active = false
    dragRef.current.currentX = e.clientX
    dragRef.current.currentY = e.clientY
    const c = rectFromDrag(dragRef.current, imgRef.current)
    if (c.w > 2 && c.h > 2) {
      onCropDrawn(c)
    }
    setLiveCrop(null)
  }

  const displayCrop = liveCrop ?? crop

  return (
    <div
      className={`relative bg-[#161618] border rounded-xl overflow-hidden transition-all flex flex-col ${
        selected ? 'border-purple-500 ring-1 ring-purple-500/40' : 'border-[#2a2a2a] hover:border-[#444]'
      } ${cropMode ? 'cursor-crosshair' : 'cursor-pointer'}`}
      onClick={() => !cropMode && item.status === 'loaded' && onToggle()}
    >
      {/* Checkbox */}
      {item.status === 'loaded' && !cropMode && (
        <div className={`absolute top-2 left-2 z-10 w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all ${
          selected ? 'bg-purple-600 border-purple-600' : 'border-white/40 bg-black/50'
        }`}>
          {selected && (
            <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
            </svg>
          )}
        </div>
      )}

      {/* Image area */}
      <div
        ref={imgRef}
        className="relative aspect-[3/4] bg-[#111] flex items-center justify-center overflow-hidden select-none"
        onMouseDown={onMouseDown}
        onMouseMove={onMouseMove}
        onMouseUp={onMouseUp}
        onMouseLeave={() => { if (dragRef.current.active) { dragRef.current.active = false; setLiveCrop(null) } }}
      >
        {item.status === 'loaded' && item.imageUrl ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={item.imageUrl} alt={item.title}
            className="w-full h-full object-cover"
            draggable={false}
          />
        ) : item.status === 'loading' || item.status === 'pending' ? (
          <div className="flex flex-col items-center gap-2">
            <div className="w-8 h-8 border-2 border-purple-400/30 border-t-purple-400 rounded-full animate-spin" />
            <span className="text-[10px] text-gray-600">{item.status === 'loading' ? 'Loading...' : 'Queued'}</span>
          </div>
        ) : (
          <div className="flex flex-col items-center gap-2 px-4 text-center">
            <svg className="w-8 h-8 text-red-400/50" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 9v2m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
            </svg>
            <span className="text-[10px] text-red-400/70 leading-tight">{item.error || 'Failed'}</span>
          </div>
        )}

        {/* Crop overlay */}
        {displayCrop && item.status === 'loaded' && <CropOverlay crop={displayCrop} />}

        {/* Crop mode hint */}
        {cropMode && item.status === 'loaded' && !liveCrop && !crop && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/20 pointer-events-none">
            <span className="text-xs text-blue-300 bg-black/60 px-2 py-1 rounded-lg">Drag to set crop</span>
          </div>
        )}
      </div>

      {/* Title bar */}
      <div className="px-2.5 py-2 border-t border-[#2a2a2a] flex items-center gap-2 min-w-0">
        {/* Google Image Search button */}
        <a
          href={googleImageUrl(item.title)}
          target="_blank"
          rel="noopener noreferrer"
          onClick={e => e.stopPropagation()}
          title={`Search "${item.title}" on Google Images (last 24h)`}
          className="shrink-0 w-6 h-6 flex items-center justify-center rounded-md text-gray-500 hover:text-blue-400 hover:bg-blue-500/10 transition-colors"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
          </svg>
        </a>
        <p className="text-[11px] text-gray-300 truncate leading-tight" title={item.title}>
          {item.title || <span className="text-gray-600 italic">no title</span>}
        </p>
      </div>
    </div>
  )
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function GridPage() {
  const router = useRouter()
  const [items, setItems] = useState<GridItem[]>([])
  const [fileName, setFileName] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState<FilterTab>('all')

  // Scraping
  const [scraping, setScraping] = useState(false)
  const [scrapeProgress, setScrapeProgress] = useState({ done: 0, total: 0 })
  const hasStarted = useRef(false)
  const abortRef = useRef(false)

  // Crop
  const [crop, setCrop] = useState<CropRect | null>(null)
  const [cropMode, setCropMode] = useState(false)

  // Duplicates modal
  const [showDupes, setShowDupes] = useState(false)
  const [dupes, setDupes] = useState<{ title: string; count: number; ids: string[] }[]>([])
  // When true, the grid only shows the first item for each unique title.
  const [hideDuplicates, setHideDuplicates] = useState(false)

  // ── Load from sessionStorage ─────────────────────────────────────────────────

  useEffect(() => {
    try {
      const raw = sessionStorage.getItem('gridUrls')
      const name = sessionStorage.getItem('gridFile') || 'file'
      if (!raw) { router.push('/projects'); return }
      const urls: string[] = JSON.parse(raw)
      if (!urls.length) { router.push('/projects'); return }
      setFileName(name)
      setItems(urls.map((url, i) => ({
        id: `item-${i}`,
        url,
        imageUrl: null,
        status: 'pending',
        error: null,
        title: titleFromUrl(url),
      })))
    } catch { router.push('/projects') }
  }, [router])

  // Load saved crop
  useEffect(() => {
    const saved = loadCrop()
    if (saved) setCrop(saved)
  }, [])

  // ── Scraping ─────────────────────────────────────────────────────────────────

  const scrapeAll = useCallback(async () => {
    setScraping(true)
    abortRef.current = false
    const queue = items.filter(i => i.status === 'pending')
    setScrapeProgress({ done: items.filter(i => i.status === 'loaded').length, total: items.length })

    let doneCount = items.filter(i => i.status !== 'pending').length
    const CONCURRENCY = 4

    const worker = async () => {
      while (queue.length > 0) {
        if (abortRef.current) return
        const item = queue.shift()!

        setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: 'loading' } : p))

        try {
          const res = await fetch('/api/scrape', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: item.url }),
          })
          if (!res.ok) {
            const d = await res.json().catch(() => ({}))
            throw new Error(d.error || `HTTP ${res.status}`)
          }
          const { imageUrl } = await res.json()
          const proxy = weservUrl(imageUrl)
          setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: 'loaded', imageUrl: proxy } : p))
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed'
          setItems(prev => prev.map(p => p.id === item.id ? { ...p, status: 'failed', error: msg } : p))
        }

        doneCount++
        setScrapeProgress({ done: doneCount, total: items.length })
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
    setScraping(false)
  }, [items])

  useEffect(() => {
    if (items.length > 0 && !hasStarted.current) {
      hasStarted.current = true
      scrapeAll()
    }
  }, [items.length, scrapeAll])

  // Auto-select loaded items
  useEffect(() => {
    const loadedIds = items.filter(i => i.status === 'loaded').map(i => i.id)
    setSelected(new Set(loadedIds))
  }, [items.filter(i => i.status === 'loaded').length]) // eslint-disable-line react-hooks/exhaustive-deps

  // ── Counts ───────────────────────────────────────────────────────────────────

  const counts = {
    all: items.length,
    loaded: items.filter(i => i.status === 'loaded').length,
    loading: items.filter(i => i.status === 'loading' || i.status === 'pending').length,
    failed: items.filter(i => i.status === 'failed').length,
  }

  const filteredByStatus = filter === 'all' ? items
    : filter === 'loaded' ? items.filter(i => i.status === 'loaded')
    : filter === 'loading' ? items.filter(i => i.status === 'loading' || i.status === 'pending')
    : items.filter(i => i.status === 'failed')

  // Keep only the first item per unique normalized title when the toggle is on.
  const visibleItems = hideDuplicates
    ? (() => {
        const seen = new Set<string>()
        return filteredByStatus.filter(i => {
          const key = i.title.trim().toLowerCase()
          if (seen.has(key)) return false
          seen.add(key)
          return true
        })
      })()
    : filteredByStatus

  const loadedItems = items.filter(i => i.status === 'loaded')

  // ── Crop ─────────────────────────────────────────────────────────────────────

  const handleCropDrawn = (c: CropRect) => {
    setCrop(c)
    saveCrop(c)
    setCropMode(false)
    toast.success('Crop saved — applied to all designs')
  }

  const clearCrop = () => {
    setCrop(null)
    saveCrop(null)
    toast.success('Crop cleared')
  }

  // ── Count Duplicates ─────────────────────────────────────────────────────────

  const countDuplicates = () => {
    const map = new Map<string, string[]>()
    for (const item of items) {
      const t = item.title.trim().toLowerCase()
      if (!map.has(t)) map.set(t, [])
      map.get(t)!.push(item.id)
    }
    const result = [...map.entries()]
      .filter(([, ids]) => ids.length > 1)
      .map(([title, ids]) => ({ title, count: ids.length, ids }))
      .sort((a, b) => b.count - a.count)
    setDupes(result)
    setShowDupes(true)
    if (!result.length) toast.info('No duplicate titles found')
  }

  // ── Select all visible loaded ────────────────────────────────────────────────

  const allLoadedVisible = visibleItems.filter(i => i.status === 'loaded')
  const allVisibleSelected = allLoadedVisible.length > 0 && allLoadedVisible.every(i => selected.has(i.id))

  const toggleSelectAll = () => {
    if (allVisibleSelected) {
      setSelected(prev => {
        const n = new Set(prev)
        allLoadedVisible.forEach(i => n.delete(i.id))
        return n
      })
    } else {
      setSelected(prev => {
        const n = new Set(prev)
        allLoadedVisible.forEach(i => n.add(i.id))
        return n
      })
    }
  }

  // ── Render ────────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col h-screen bg-[#0f0f0f]">

      {/* ── Top bar ──────────────────────────────────────────────────────────── */}
      <div className="bg-[#161618] border-b border-[#2a2a2a] px-4 py-2.5 flex items-center gap-2 flex-wrap shrink-0">

        {/* File name */}
        <div className="flex items-center gap-2 mr-2">
          <svg className="w-4 h-4 text-gray-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
          </svg>
          <span className="text-sm text-gray-300 font-medium max-w-[200px] truncate" title={fileName}>{fileName}</span>
        </div>

        <div className="h-5 w-px bg-[#333]" />

        {/* Set Crop */}
        <button
          onClick={() => { if (cropMode) { setCropMode(false) } else { setCropMode(true); toast.info('Drag on any image to set crop area') } }}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
            cropMode
              ? 'bg-blue-600 text-white'
              : crop
              ? 'bg-blue-500/20 text-blue-400 hover:bg-blue-500/30 border border-blue-500/30'
              : 'bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333]'
          }`}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
          </svg>
          {cropMode ? 'Cancel Crop' : 'Set Crop'}
        </button>

        {crop && !cropMode && (
          <button onClick={clearCrop}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] text-gray-400 hover:text-red-400 hover:bg-red-500/10 border border-[#333] transition-colors">
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
            Clear Crop
          </button>
        )}

        {/* Count Duplicates */}
        <button
          onClick={countDuplicates}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333] transition-colors"
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
          </svg>
          Count Duplicates
        </button>

        {/* Hide Duplicates toggle — keeps only first item per unique title */}
        <button
          onClick={() => setHideDuplicates(v => !v)}
          className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
            hideDuplicates
              ? 'bg-purple-600 text-white border border-purple-500'
              : 'bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333]'
          }`}
        >
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
          </svg>
          {hideDuplicates ? 'Show All' : 'Hide Duplicates'}
        </button>

        {/* Select all */}
        <button
          onClick={toggleSelectAll}
          disabled={allLoadedVisible.length === 0}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          {allVisibleSelected ? 'Deselect all' : 'Select all'}
        </button>

        <div className="flex-1" />

        {/* Progress */}
        {scraping && (
          <span className="text-xs text-gray-500">
            Loading {scrapeProgress.done}/{scrapeProgress.total}...
          </span>
        )}

        {/* Filter tabs */}
        <div className="flex items-center gap-1">
          {(['all', 'loaded', 'loading', 'failed'] as FilterTab[]).map(tab => (
            <button key={tab}
              onClick={() => setFilter(tab)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors capitalize ${
                filter === tab
                  ? tab === 'failed'
                    ? 'bg-red-600 text-white'
                    : 'bg-purple-600 text-white'
                  : 'text-gray-400 hover:text-white hover:bg-[#2a2a2a]'
              }`}
            >
              {tab === 'all' ? 'All' : tab.charAt(0).toUpperCase() + tab.slice(1)} ({counts[tab]})
            </button>
          ))}
        </div>
      </div>

      {/* Progress bar */}
      {scraping && (
        <div className="h-0.5 bg-[#1a1a1a] shrink-0">
          <div className="h-full bg-purple-500 transition-all duration-300"
            style={{ width: `${scrapeProgress.total > 0 ? (scrapeProgress.done / scrapeProgress.total) * 100 : 0}%` }} />
        </div>
      )}

      {/* Crop mode banner */}
      {cropMode && (
        <div className="bg-blue-600/20 border-b border-blue-500/30 px-4 py-2 text-center text-xs text-blue-300 shrink-0">
          Crop mode active — drag on any image to define the crop area. It will be applied to all designs and saved for future sessions.
        </div>
      )}

      {/* Selection bar */}
      {selected.size > 0 && !cropMode && (
        <div className="bg-purple-600/10 border-b border-purple-500/20 px-4 py-1.5 flex items-center gap-3 shrink-0">
          <span className="text-xs text-purple-300">{selected.size} of {loadedItems.length} selected</span>
          <div className="flex-1" />
          <button
            onClick={() => {
              const imgs = items.filter(i => selected.has(i.id) && i.imageUrl).map(i => ({
                id: i.id, label: i.title, url: i.imageUrl!, originalUrl: i.url,
              }))
              if (!imgs.length) { toast.error('No images selected'); return }
              sessionStorage.setItem('transformImages', JSON.stringify(imgs))
              router.push('/projects/ai-transform')
            }}
            className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors flex items-center gap-1.5"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
            </svg>
            Transform {selected.size} image{selected.size !== 1 ? 's' : ''}
          </button>
        </div>
      )}

      {/* ── Grid ─────────────────────────────────────────────────────────────── */}
      <div className="flex-1 overflow-y-auto p-4">
        {visibleItems.length === 0 ? (
          <div className="flex items-center justify-center h-full">
            <div className="text-center">
              <div className="w-16 h-16 mx-auto rounded-2xl bg-[#161618] border border-[#2a2a2a] flex items-center justify-center mb-4">
                <svg className="w-8 h-8 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6z" />
                </svg>
              </div>
              <p className="text-gray-500 text-sm">No items match this filter</p>
            </div>
          </div>
        ) : (
          <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
            {visibleItems.map(item => (
              <DesignCard
                key={item.id}
                item={item}
                selected={selected.has(item.id)}
                onToggle={() => setSelected(prev => {
                  const n = new Set(prev); n.has(item.id) ? n.delete(item.id) : n.add(item.id); return n
                })}
                crop={crop}
                cropMode={cropMode}
                onCropDrawn={handleCropDrawn}
              />
            ))}
          </div>
        )}
      </div>

      {/* ── Duplicates modal ─────────────────────────────────────────────────── */}
      {showDupes && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4" onClick={() => setShowDupes(false)}>
          <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-2xl w-full max-w-lg max-h-[80vh] flex flex-col" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between px-5 py-4 border-b border-[#2a2a2a]">
              <h2 className="text-base font-semibold text-white">Duplicate Titles</h2>
              <button onClick={() => setShowDupes(false)} className="text-gray-500 hover:text-white text-xl">&times;</button>
            </div>
            <div className="flex-1 overflow-y-auto p-5">
              {dupes.length === 0 ? (
                <p className="text-gray-500 text-sm text-center py-8">No duplicate titles found</p>
              ) : (
                <div className="space-y-2">
                  {dupes.map((d, i) => (
                    <div key={i} className="flex items-center justify-between bg-[#161618] border border-[#2a2a2a] rounded-xl px-4 py-3">
                      <p className="text-sm text-gray-200 truncate flex-1 mr-4 capitalize">{d.title}</p>
                      <span className="shrink-0 px-2.5 py-1 rounded-full bg-red-500/20 text-red-400 text-xs font-bold">×{d.count}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="px-5 py-3 border-t border-[#2a2a2a] text-xs text-gray-500 text-center">
              {dupes.length > 0 ? `${dupes.reduce((s, d) => s + d.count, 0)} duplicates across ${dupes.length} titles` : 'All titles are unique'}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
