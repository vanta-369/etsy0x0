'use client'

import { useState, useEffect, useRef, useCallback } from 'react'
import { toast } from 'sonner'
import { dbLoadArray, dbSaveArray, dbGet, dbSet } from '@/lib/mockup-db'

// ─── Types ──────────────────────────────────────────────────────────────────

interface MockupItem { id: string; name: string; dataUrl: string; enabled: boolean; designId?: string }
interface DesignItem  { id: string; name: string; dataUrl: string }
interface Placement   { x: number; y: number; w: number; h: number; rotation: number }
type HandleType = 'move' | 'resize-tl' | 'resize-tr' | 'resize-bl' | 'resize-br' | 'rotate' | null

interface SectionData {
  id: string
  label: string
  color: 'white' | 'black'
  mockupIds: string[]
  designIds: string[]          // ← multi-select pool for this section
  activeDesignId: string | null // which one is being edited right now
  // Bundle mode: per-mockup subset of section designs to render simultaneously.
  // Key = mockupId, value = ordered list of designIds to display on it.
  // When undefined / empty for a given mockup, we fall back to showing only
  // the section's activeDesignId (the original single-design behaviour).
  mockupDesigns?: Record<string, string[]>
  // Per-mockup grid layout override for the "+ Add All" arrangement. When set,
  // addAllDesignsToMockup uses these columns/rows instead of auto-calculating
  // a square-ish layout from the design count.
  mockupGrid?: Record<string, { cols: number; rows: number }>
  // Video mode per mockup — when enabled, designs in this mockup's list
  // cycle one-at-a-time at the configured `speedMs` cadence. Renders a single
  // design instead of the full grid; powers the "Export Video" output too.
  videoMockups?: Record<string, { enabled: boolean; speedMs: number }>
}

// Placement key: "mockupId__designId"
function plKey(mockupId: string, designId: string) { return `${mockupId}__${designId}` }

const DEFAULT_PL: Placement = { x: 20, y: 20, w: 60, h: 60, rotation: 0 }

export default function MockupsEmbed({ onExportDone }: { onExportDone?: () => void } = {}) {
  const [mockups, setMockups]               = useState<MockupItem[]>([])
  const [designs, setDesigns]               = useState<DesignItem[]>([])
  const [placements, setPlacements]         = useState<Record<string, Placement>>({})
  const [opacity, setOpacity]               = useState(90)
  const [watermark, setWatermark]           = useState(false)
  const [watermarkText, setWatermarkText]   = useState('DRAFT')
  const [selectedDesignIds, setSelectedDesignIds] = useState<Set<string>>(new Set())
  // Bundle mode: surfaces a bulk action that lets the user push every selected
  // library design into a single section in one click, plus per-tile "→ Other"
  // move buttons for shuffling designs between sections.
  const [bundleMode, setBundleMode] = useState(false)
  // Click-swap reordering state. First click on a per-mockup design tile sets
  // this; second click on another design (in the same mockup) swaps the two
  // positions in mockupDesigns[mockupId] and clears the state.
  const [swapSource, setSwapSource] = useState<{ mockupId: string; designId: string } | null>(null)
  // Cycling index per video-enabled mockup — the design currently being
  // shown by the preview interval. Keyed by mockupId.
  const [cycleIndex, setCycleIndex] = useState<Record<string, number>>({})
  // Set of mockup ids currently being recorded — disables their preview tile
  // interactions until export finishes.
  const [recordingMockup, setRecordingMockup] = useState<string | null>(null)
  const [exporting, setExporting]           = useState(false)
  const [exportProgress, setExportProgress] = useState({ done: 0, total: 0 })
  const [mounted, setMounted]               = useState(false)
  const [zoom, setZoom]                     = useState(100)

  const [sections, setSections] = useState<SectionData[]>([
    { id: 'white', label: 'White Mockups', color: 'white', mockupIds: [], designIds: [], activeDesignId: null },
    { id: 'black', label: 'Black Mockups', color: 'black', mockupIds: [], designIds: [], activeDesignId: null },
  ])

  const activeDragMockupId = useRef<string | null>(null)
  const mockupFileRef = useRef<HTMLInputElement>(null)
  const designFileRef = useRef<HTMLInputElement>(null)
  const uploadTargetSection = useRef<string>('white')

  const dragRef = useRef<{
    type: HandleType
    startX: number; startY: number
    startPl: Placement
    cw: number; ch: number
    mockupId: string | null
    designId: string | null
  }>({ type: null, startX: 0, startY: 0, startPl: DEFAULT_PL, cw: 0, ch: 0, mockupId: null, designId: null })

  const mockupRefs = useRef<Record<string, HTMLDivElement | null>>({})

  // ── Load from DB ──────────────────────────────────────────────────────────

  useEffect(() => {
    setMounted(true)
    ;(async () => {
      try {
        const m  = await dbLoadArray<MockupItem>('mockups')
        let d    = await dbLoadArray<DesignItem>('designs')
        const pl = await dbGet<Record<string, Placement>>('placements', '__all') ?? {}
        const sec = await dbGet<SectionData[]>('sections', '__all')
        const savedZoom = await dbGet<number>('sections', '__zoom')

        // Cross-page handoff: PNGs sent from the Scrape page's "Add to Mockup"
        // button arrive as base64 data URLs in sessionStorage. Convert to
        // DesignItem and append to the design library, then clear the key so
        // we don't re-import on the next mount.
        try {
          const raw = sessionStorage.getItem('mockup_pending_designs')
          if (raw) {
            sessionStorage.removeItem('mockup_pending_designs')
            const pending = JSON.parse(raw) as Array<{ name: string; dataUrl: string }>
            const added: DesignItem[] = pending
              .filter(p => p?.dataUrl && p.dataUrl.startsWith('data:'))
              .map(p => ({ id: crypto.randomUUID(), name: p.name || 'imported', dataUrl: p.dataUrl }))
            if (added.length) {
              d = [...d, ...added]
              dbSaveArray('designs', d)
              toast.success(`Imported ${added.length} design${added.length !== 1 ? 's' : ''} from Scrape`)
            }
          }
        } catch { /* ignore handoff errors — the rest of init must still run */ }

        setMockups(m); setDesigns(d); setPlacements(pl)
        setSelectedDesignIds(new Set(d.map(x => x.id)))
        if (savedZoom) setZoom(savedZoom)
        if (sec && sec.length) {
          // Migrate old single-designId sections to multi designIds
          const migrated = sec.map(s => {
            const old = s as SectionData & { designId?: string | null }
            if (!s.designIds && old.designId) {
              return { ...s, designIds: [old.designId], activeDesignId: old.designId }
            }
            if (!s.designIds) return { ...s, designIds: [], activeDesignId: null }
            return s
          })
          setSections(migrated)
        } else if (m.length) {
          setSections(prev => prev.map(s => s.id === 'white' ? { ...s, mockupIds: m.map(x => x.id) } : s))
        }
      } catch {}
    })()
  }, [])

  // Live cycling preview — for every video-enabled mockup that has at least
  // one assigned design, start an interval that advances cycleIndex[mockupId]
  // by 1 (mod design count). Intervals are torn down + recreated when the
  // user toggles video on/off, changes the speed, adds/removes designs, or
  // unmounts the component. Pure DOM API (setInterval) — no deps.
  useEffect(() => {
    const timers: number[] = []
    const validIdSet = new Set(designs.map(d => d.id))
    for (const sec of sections) {
      for (const [mId, cfg] of Object.entries(sec.videoMockups ?? {})) {
        if (!cfg?.enabled) continue
        const ids = (sec.mockupDesigns?.[mId] ?? []).filter(id => validIdSet.has(id))
        if (ids.length < 2) continue
        const speed = Math.max(100, cfg.speedMs || DEFAULT_VIDEO_SPEED_MS)
        const t = window.setInterval(() => {
          setCycleIndex(prev => ({ ...prev, [mId]: ((prev[mId] ?? 0) + 1) % ids.length }))
        }, speed)
        timers.push(t)
      }
    }
    return () => { timers.forEach(t => window.clearInterval(t)) }
  }, [sections, designs])

  const saveMockups = (m: MockupItem[]) => { setMockups(m); dbSaveArray('mockups', m) }
  const saveDesigns = (d: DesignItem[]) => { setDesigns(d); dbSaveArray('designs', d) }
  const saveSections = (s: SectionData[]) => { setSections(s); dbSet('sections', '__all', s) }

  // ── Placement update (keyed by mockupId + designId) ───────────────────────

  const updatePlacementFor = useCallback((mockupId: string, designId: string, patch: Partial<Placement>) => {
    setPlacements(prev => {
      const key = plKey(mockupId, designId)
      const next = { ...prev, [key]: { ...(prev[key] ?? DEFAULT_PL), ...patch } }
      dbSet('placements', '__all', next)
      return next
    })
  }, [])

  // ── Drag handlers ─────────────────────────────────────────────────────────

  const startDrag = (e: React.MouseEvent, type: HandleType, mockupId: string, designId: string) => {
    e.preventDefault(); e.stopPropagation()
    const el = mockupRefs.current[mockupId]
    if (!el) return
    const rect = el.getBoundingClientRect()
    const key = plKey(mockupId, designId)
    const currentPl = placements[key] ?? DEFAULT_PL
    dragRef.current = { type, startX: e.clientX, startY: e.clientY, startPl: { ...currentPl }, cw: rect.width, ch: rect.height, mockupId, designId }
    activeDragMockupId.current = mockupId
  }

  const onMouseMove = useCallback((e: MouseEvent) => {
    const d = dragRef.current
    if (!d.type || !d.mockupId || !d.designId) return
    const dx = (e.clientX - d.startX) / d.cw * 100
    const dy = (e.clientY - d.startY) / d.ch * 100
    const p  = d.startPl
    if      (d.type === 'move')      updatePlacementFor(d.mockupId, d.designId, { x: p.x + dx, y: p.y + dy })
    else if (d.type === 'resize-br') updatePlacementFor(d.mockupId, d.designId, { w: Math.max(5, p.w + dx), h: Math.max(5, p.h + dy) })
    else if (d.type === 'resize-bl') updatePlacementFor(d.mockupId, d.designId, { x: p.x + dx, w: Math.max(5, p.w - dx), h: Math.max(5, p.h + dy) })
    else if (d.type === 'resize-tr') updatePlacementFor(d.mockupId, d.designId, { y: p.y + dy, w: Math.max(5, p.w + dx), h: Math.max(5, p.h - dy) })
    else if (d.type === 'resize-tl') updatePlacementFor(d.mockupId, d.designId, { x: p.x + dx, y: p.y + dy, w: Math.max(5, p.w - dx), h: Math.max(5, p.h - dy) })
    else if (d.type === 'rotate') {
      const el = mockupRefs.current[d.mockupId]
      if (!el) return
      const rect = el.getBoundingClientRect()
      const cx = rect.left + (p.x + p.w / 2) / 100 * rect.width
      const cy = rect.top  + (p.y + p.h / 2) / 100 * rect.height
      updatePlacementFor(d.mockupId, d.designId, { rotation: Math.atan2(e.clientY - cy, e.clientX - cx) * 180 / Math.PI + 90 })
    }
  }, [updatePlacementFor])

  const onMouseUp = useCallback(() => {
    dragRef.current.type = null
    dragRef.current.mockupId = null
    dragRef.current.designId = null
    activeDragMockupId.current = null
  }, [])

  useEffect(() => {
    window.addEventListener('mousemove', onMouseMove)
    window.addEventListener('mouseup', onMouseUp)
    return () => { window.removeEventListener('mousemove', onMouseMove); window.removeEventListener('mouseup', onMouseUp) }
  }, [onMouseMove, onMouseUp])

  // ── Uploads ───────────────────────────────────────────────────────────────

  const handleMockupUpload = (files: FileList | null) => {
    if (!files) return
    const sectionId = uploadTargetSection.current
    Array.from(files).forEach(file => {
      const reader = new FileReader()
      reader.onload = e => {
        const dataUrl = e.target?.result as string
        const item: MockupItem = { id: crypto.randomUUID(), name: file.name.replace(/\.[^.]+$/, ''), dataUrl, enabled: true }
        setMockups(prev => { const next = [...prev, item]; dbSaveArray('mockups', next); return next })
        setSections(prev => {
          const next = prev.map(s => s.id === sectionId ? { ...s, mockupIds: [...s.mockupIds, item.id] } : s)
          dbSet('sections', '__all', next)
          return next
        })
        toast.success(`Mockup "${item.name}" added`)
      }
      reader.readAsDataURL(file)
    })
  }

  // Read a Blob as a base64 data URL — used by both regular file uploads and
  // ZIP entry extraction.
  const blobToDataUrl = (blob: Blob): Promise<string> => new Promise((resolve, reject) => {
    const r = new FileReader()
    r.onload = () => resolve(String(r.result ?? ''))
    r.onerror = () => reject(new Error('read failed'))
    r.readAsDataURL(blob)
  })

  // Scan a PNG's alpha channel to find the tight bounding box of non-transparent
  // pixels, then crop the image to that box. Equivalent to ImageMagick's
  // `mogrify -trim +repage` for PNGs with transparent padding. Returns a Blob
  // (PNG, transparency preserved) — call sites can re-wrap as data URL/file.
  // Threshold = minimum alpha to consider opaque; default 0 catches even 1/255.
  async function trimTransparentEdges(src: string | Blob, threshold = 0): Promise<Blob> {
    const url = typeof src === 'string' ? src : URL.createObjectURL(src)
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image()
        i.onload = () => resolve(i)
        i.onerror = () => reject(new Error('image load failed'))
        i.src = url
      })
      const w = img.naturalWidth, h = img.naturalHeight
      const canvas = document.createElement('canvas')
      canvas.width = w; canvas.height = h
      const ctx = canvas.getContext('2d')!
      ctx.drawImage(img, 0, 0)
      const data = ctx.getImageData(0, 0, w, h).data
      let minX = w, minY = h, maxX = -1, maxY = -1
      // Walk the alpha channel — every 4th byte starting at offset 3.
      for (let y = 0; y < h; y++) {
        const rowStart = y * w * 4 + 3
        for (let x = 0; x < w; x++) {
          if (data[rowStart + x * 4] > threshold) {
            if (x < minX) minX = x
            if (x > maxX) maxX = x
            if (y < minY) minY = y
            if (y > maxY) maxY = y
          }
        }
      }
      if (maxX < 0) {
        // Fully transparent image — nothing to trim, return original.
        return await new Promise<Blob>((resolve, reject) =>
          canvas.toBlob(b => b ? resolve(b) : reject(new Error('blob failed')), 'image/png'))
      }
      const cw = maxX - minX + 1, ch = maxY - minY + 1
      const out = document.createElement('canvas')
      out.width = cw; out.height = ch
      out.getContext('2d')!.drawImage(canvas, minX, minY, cw, ch, 0, 0, cw, ch)
      return await new Promise<Blob>((resolve, reject) =>
        out.toBlob(b => b ? resolve(b) : reject(new Error('blob failed')), 'image/png'))
    } finally {
      if (src instanceof Blob) URL.revokeObjectURL(url)
    }
  }

  // Tracks the in-flight trim operation so the buttons can show a spinner /
  // disable themselves during a batch run.
  const [trimming, setTrimming] = useState(false)

  // Trim every design in the library in place — saves the cropped PNG back
  // to IndexedDB so subsequent mockups use the tight version.
  const trimAllDesignsInPlace = async () => {
    if (!designs.length) { toast.error('No designs in library'); return }
    setTrimming(true)
    toast.info(`Trimming ${designs.length} design${designs.length !== 1 ? 's' : ''}…`)
    try {
      const updated: DesignItem[] = []
      for (const d of designs) {
        try {
          const trimmedBlob = await trimTransparentEdges(d.dataUrl)
          const dataUrl = await blobToDataUrl(trimmedBlob)
          updated.push({ ...d, dataUrl })
        } catch {
          // Keep the original if a particular file fails (rare).
          updated.push(d)
        }
      }
      setDesigns(updated)
      dbSaveArray('designs', updated)
      toast.success(`Trimmed ${updated.length} design${updated.length !== 1 ? 's' : ''}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Trim failed')
    }
    setTrimming(false)
  }

  // Add transparent padding to the bottom of a PNG. Design stays anchored to
  // the top — no resize, no fill, alpha channel preserved. Equivalent to
  // ImageMagick's `-background none -gravity north -splice 0x<padPx>`.
  async function padBottomTransparent(src: string | Blob, padPx: number): Promise<Blob> {
    const url = typeof src === 'string' ? src : URL.createObjectURL(src)
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const i = new Image()
        i.onload = () => resolve(i)
        i.onerror = () => reject(new Error('image load failed'))
        i.src = url
      })
      const w = img.naturalWidth, h = img.naturalHeight
      const out = document.createElement('canvas')
      out.width = w
      out.height = h + Math.max(0, Math.round(padPx))
      // Canvas starts fully transparent — drawing the source at (0,0) anchors
      // the design to the top and leaves the bottom strip untouched (alpha 0).
      out.getContext('2d')!.drawImage(img, 0, 0)
      return await new Promise<Blob>((resolve, reject) =>
        out.toBlob(b => b ? resolve(b) : reject(new Error('blob failed')), 'image/png'))
    } finally {
      if (src instanceof Blob) URL.revokeObjectURL(url)
    }
  }

  // Editable pad amount, default 200 — controls both in-place and ZIP actions.
  const [padBottomPx, setPadBottomPx] = useState(200)
  const [padding, setPadding] = useState(false)

  const padAllDesignsInPlace = async () => {
    if (!designs.length) { toast.error('No designs in library'); return }
    if (padBottomPx <= 0) { toast.error('Pad amount must be greater than 0'); return }
    setPadding(true)
    toast.info(`Padding bottom of ${designs.length} design${designs.length !== 1 ? 's' : ''} by ${padBottomPx}px…`)
    try {
      const updated: DesignItem[] = []
      for (const d of designs) {
        try {
          const padded = await padBottomTransparent(d.dataUrl, padBottomPx)
          const dataUrl = await blobToDataUrl(padded)
          updated.push({ ...d, dataUrl })
        } catch {
          updated.push(d) // keep original on per-file failure
        }
      }
      setDesigns(updated)
      dbSaveArray('designs', updated)
      toast.success(`Padded ${updated.length} design${updated.length !== 1 ? 's' : ''}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Pad failed')
    }
    setPadding(false)
  }

  const downloadPaddedZip = async () => {
    if (!designs.length) { toast.error('No designs to pad'); return }
    if (padBottomPx <= 0) { toast.error('Pad amount must be greater than 0'); return }
    setPadding(true)
    toast.info(`Preparing ${designs.length} padded PNG${designs.length !== 1 ? 's' : ''}…`)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      const seen = new Map<string, number>()
      let ok = 0, fail = 0
      for (const d of designs) {
        try {
          const padded = await padBottomTransparent(d.dataUrl, padBottomPx)
          const cleanBase = d.name.replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'design'
          const seq = (seen.get(cleanBase) ?? 0) + 1
          seen.set(cleanBase, seq)
          const fileName = seq === 1 ? `${cleanBase}.png` : `${cleanBase} (${seq}).png`
          zip.file(fileName, padded)
          ok++
        } catch {
          fail++
        }
      }
      const blob = await zip.generateAsync({ type: 'blob' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `designs-padded-${padBottomPx}px-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      toast.success(`Downloaded ${ok} padded PNG${ok !== 1 ? 's' : ''}${fail ? `, ${fail} failed` : ''}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'ZIP failed')
    }
    setPadding(false)
  }

  // Trim every design and pack the result as a ZIP. Uses the design's stored
  // `name` as the file name so a designs library imported from a ZIP comes out
  // with the same filenames it went in with.
  const downloadTrimmedZip = async () => {
    if (!designs.length) { toast.error('No designs to trim'); return }
    setTrimming(true)
    toast.info(`Preparing ${designs.length} trimmed PNG${designs.length !== 1 ? 's' : ''}…`)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      const seen = new Map<string, number>()
      let ok = 0, fail = 0
      for (const d of designs) {
        try {
          const trimmed = await trimTransparentEdges(d.dataUrl)
          // Strip any non-fs-safe chars from the design name.
          const cleanBase = d.name.replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'design'
          const seq = (seen.get(cleanBase) ?? 0) + 1
          seen.set(cleanBase, seq)
          const fileName = seq === 1 ? `${cleanBase}.png` : `${cleanBase} (${seq}).png`
          zip.file(fileName, trimmed)
          ok++
        } catch {
          fail++
        }
      }
      const blob = await zip.generateAsync({ type: 'blob' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `designs-trimmed-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      toast.success(`Downloaded ${ok} trimmed PNG${ok !== 1 ? 's' : ''}${fail ? `, ${fail} failed` : ''}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'ZIP failed')
    }
    setTrimming(false)
  }

  // Append a batch of designs to state + IndexedDB in one go (avoids the race
  // where multiple setDesigns(prev => …) calls overwrite each other when
  // unpacking a ZIP with many entries in rapid succession).
  const addDesignsBatch = (items: DesignItem[]) => {
    if (!items.length) return
    setDesigns(prev => {
      const next = [...prev, ...items]
      dbSaveArray('designs', next)
      return next
    })
    setSelectedDesignIds(prev => new Set([...prev, ...items.map(i => i.id)]))
  }

  const handleDesignUpload = async (files: FileList | null) => {
    if (!files) return
    const ACCEPT = /\.(png|jpe?g|webp|gif|bmp|svg)$/i
    const batch: DesignItem[] = []

    for (const file of Array.from(files)) {
      const isZip = file.type === 'application/zip'
        || file.type === 'application/x-zip-compressed'
        || file.name.toLowerCase().endsWith('.zip')

      if (isZip) {
        // Unpack every image entry from the ZIP into individual DesignItems.
        try {
          const JSZip = (await import('jszip')).default
          const zip = await JSZip.loadAsync(await file.arrayBuffer())
          const entries = Object.values(zip.files).filter(f => !f.dir && ACCEPT.test(f.name))
          if (!entries.length) { toast.error(`No images found in "${file.name}"`); continue }
          toast.info(`Unpacking ${entries.length} image${entries.length !== 1 ? 's' : ''} from "${file.name}"…`)
          for (const entry of entries) {
            const blob = await entry.async('blob')
            const dataUrl = await blobToDataUrl(blob)
            const cleanName = entry.name.split('/').pop()!.replace(/\.[^.]+$/, '')
            batch.push({ id: crypto.randomUUID(), name: cleanName, dataUrl })
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'unzip failed'
          toast.error(`ZIP error: ${msg}`)
        }
      } else {
        // Regular image upload.
        try {
          const dataUrl = await blobToDataUrl(file)
          batch.push({
            id: crypto.randomUUID(),
            name: file.name.replace(/\.[^.]+$/, ''),
            dataUrl,
          })
        } catch { /* skip individual failures */ }
      }
    }

    addDesignsBatch(batch)
    if (batch.length === 1) toast.success(`Design "${batch[0].name}" added`)
    else if (batch.length > 1) toast.success(`${batch.length} designs added`)
  }

  // ── Toggle design in/out of a section (multi-select) ──────────────────────

  const toggleDesignInSection = (sectionId: string, designId: string) => {
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const has = s.designIds.includes(designId)
        const newIds = has ? s.designIds.filter(id => id !== designId) : [...s.designIds, designId]
        const newActive = has
          ? (s.activeDesignId === designId ? (newIds[0] ?? null) : s.activeDesignId)
          : designId // switch to newly added design for editing
        return { ...s, designIds: newIds, activeDesignId: newActive }
      })
      dbSet('sections', '__all', next)
      return next
    })
  }

  const setActiveSectionDesign = (sectionId: string, designId: string) => {
    setSections(prev => {
      const next = prev.map(s => s.id === sectionId ? { ...s, activeDesignId: designId } : s)
      dbSet('sections', '__all', next)
      return next
    })
  }

  // Move a design from one section to the other (used by the "→ Other" tile
  // button in bundle mode). Removes from source, adds to destination, and
  // promotes it to active in the destination so it's ready to edit.
  const moveDesignBetweenSections = (designId: string, fromId: string, toId: string) => {
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id === fromId) {
          const newIds = s.designIds.filter(id => id !== designId)
          const newActive = s.activeDesignId === designId ? (newIds[0] ?? null) : s.activeDesignId
          return { ...s, designIds: newIds, activeDesignId: newActive }
        }
        if (s.id === toId) {
          if (s.designIds.includes(designId)) return { ...s, activeDesignId: designId }
          return { ...s, designIds: [...s.designIds, designId], activeDesignId: designId }
        }
        return s
      })
      dbSet('sections', '__all', next)
      return next
    })
  }

  // Drop a curated set of section designs onto a single mockup and
  // auto-arrange them in a grid. Uses section.mockupGrid[mockupId] when set
  // (custom cols × rows), otherwise auto-calculates a square-ish layout.
  // `from` and `to` are 1-indexed inclusive positions; e.g. (15, 60) places
  // designs at indices 15..60 from the library order.
  const addAllDesignsToMockup = (sectionId: string, mockupId: string, from?: number, to?: number) => {
    const section = sections.find(s => s.id === sectionId)
    if (!section || !section.designIds.length) return
    // Filter out stale IDs that no longer exist in the current library —
    // happens when the user clears the library after previously assigning
    // designs to a section.
    const validIdSet = new Set(designs.map(d => d.id))
    const allIds = section.designIds.filter(id => validIdSet.has(id))
    if (!allIds.length) return
    // Convert the 1-indexed inclusive range to 0-indexed slice bounds, then
    // clamp to what's actually available.
    const start = from && from > 0 ? from - 1 : 0
    const endExclusive = to && to > 0 ? to : allIds.length
    const ids = allIds.slice(Math.max(0, start), Math.min(allIds.length, Math.max(start + 1, endExclusive)))
    if (!ids.length) return
    const custom = section.mockupGrid?.[mockupId]
    const cols = custom?.cols && custom.cols > 0 ? custom.cols : Math.ceil(Math.sqrt(ids.length))
    const rows = custom?.rows && custom.rows > 0 ? custom.rows : Math.ceil(ids.length / cols)
    // No gutter — designs sit directly against each other so the grid reads
    // like one continuous bundle preview instead of separated cells.
    const cellW = 100 / cols
    const cellH = 100 / rows

    setPlacements(prev => {
      const next = { ...prev }
      ids.forEach((dId, i) => {
        const col = i % cols
        const row = Math.floor(i / cols)
        next[plKey(mockupId, dId)] = {
          x: col * cellW,
          y: row * cellH,
          w: cellW,
          h: cellH,
          rotation: 0,
        }
      })
      dbSet('placements', '__all', next)
      return next
    })

    setSections(prev => {
      const next = prev.map(s => s.id === sectionId
        ? { ...s, mockupDesigns: { ...(s.mockupDesigns ?? {}), [mockupId]: ids } }
        : s)
      dbSet('sections', '__all', next)
      return next
    })
  }

  // Auto-select the first N designs in the library. Used by the "Pick N"
  // counter so the user can quickly grab the top 1–16 designs for bulk-add.
  const pickFirstNDesigns = (n: number) => {
    const ids = designs.slice(0, Math.max(0, Math.min(n, designs.length))).map(d => d.id)
    setSelectedDesignIds(new Set(ids))
  }

  // Move a design left/right in the library — affects every "first N" pick
  // and the per-mockup grid order from addAllDesignsToMockup.
  const moveDesign = (designId: string, direction: -1 | 1) => {
    setDesigns(prev => {
      const idx = prev.findIndex(d => d.id === designId)
      if (idx < 0) return prev
      const target = idx + direction
      if (target < 0 || target >= prev.length) return prev
      const next = [...prev]
      ;[next[idx], next[target]] = [next[target], next[idx]]
      dbSaveArray('designs', next)
      return next
    })
  }

  // ── Video mode helpers ───────────────────────────────────────────────────
  const DEFAULT_VIDEO_SPEED_MS = 800

  const toggleVideoMockup = (sectionId: string, mockupId: string) => {
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const map = { ...(s.videoMockups ?? {}) }
        const cur = map[mockupId]
        map[mockupId] = { enabled: !cur?.enabled, speedMs: cur?.speedMs ?? DEFAULT_VIDEO_SPEED_MS }
        return { ...s, videoMockups: map }
      })
      dbSet('sections', '__all', next)
      return next
    })
    // Reset preview index whenever we toggle on/off so it starts fresh.
    setCycleIndex(prev => ({ ...prev, [mockupId]: 0 }))
  }

  const setVideoSpeed = (sectionId: string, mockupId: string, speedMs: number) => {
    const clamped = Math.max(100, Math.min(5000, Math.round(speedMs)))
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const map = { ...(s.videoMockups ?? {}) }
        map[mockupId] = { enabled: map[mockupId]?.enabled ?? true, speedMs: clamped }
        return { ...s, videoMockups: map }
      })
      dbSet('sections', '__all', next)
      return next
    })
  }

  // Remove a design from a specific mockup's design list AND drop its
  // placement. Doesn't touch section.designIds (so it's still available to
  // re-add) — only removes the per-mockup assignment.
  const removeDesignFromMockup = (sectionId: string, mockupId: string, designId: string) => {
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const map = { ...(s.mockupDesigns ?? {}) }
        const list = (map[mockupId] ?? []).filter(id => id !== designId)
        map[mockupId] = list
        return { ...s, mockupDesigns: map }
      })
      dbSet('sections', '__all', next)
      return next
    })
    setPlacements(prev => {
      const next = { ...prev }
      delete next[plKey(mockupId, designId)]
      dbSet('placements', '__all', next)
      return next
    })
  }

  // Render and record a cycling video for a single mockup using only browser
  // APIs (canvas + captureStream + MediaRecorder). Each design in the
  // mockup's list shows for `speedMs`, looped `loops` times. The output
  // matches the static export's pixel dimensions so quality is preserved.
  const exportMockupVideo = async (sectionId: string, mockupId: string, loops = 1) => {
    if (recordingMockup) { toast.error('A recording is already in progress'); return }
    const section = sections.find(s => s.id === sectionId)
    const mockup = mockups.find(m => m.id === mockupId)
    if (!section || !mockup) return
    const videoCfg = section.videoMockups?.[mockupId]
    if (!videoCfg?.enabled) { toast.error('Enable video mode first'); return }

    const validIdSet = new Set(designs.map(d => d.id))
    const designIds = (section.mockupDesigns?.[mockupId] ?? [])
      .filter(id => validIdSet.has(id))
    const designItems = designIds
      .map(id => designs.find(d => d.id === id))
      .filter((d): d is DesignItem => !!d)
    if (!designItems.length) { toast.error('Add designs to this mockup first'); return }

    const speedMs = Math.max(100, videoCfg.speedMs)

    // Pre-load all images so the recording loop is tight.
    const loadImg = (src: string) => new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image()
      img.onload = () => resolve(img)
      img.onerror = () => reject(new Error('image load failed'))
      img.src = src
    })

    let mockupImg: HTMLImageElement
    let designImgs: HTMLImageElement[]
    try {
      mockupImg = await loadImg(mockup.dataUrl)
      designImgs = await Promise.all(designItems.map(d => loadImg(d.dataUrl)))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load images')
      return
    }

    const canvas = document.createElement('canvas')
    canvas.width = mockupImg.naturalWidth
    canvas.height = mockupImg.naturalHeight
    const ctx = canvas.getContext('2d')!

    // Pick the best codec supported by this browser. WEBM/VP9 is universal in
    // Chromium and Firefox; fall back to VP8 / default. Safari may produce
    // MP4 if available.
    const mimeCandidates = [
      'video/webm;codecs=vp9',
      'video/webm;codecs=vp8',
      'video/webm',
      'video/mp4',
    ]
    const mimeType = mimeCandidates.find(m => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(m)) ?? ''
    if (typeof MediaRecorder === 'undefined') {
      toast.error('MediaRecorder is not supported in this browser')
      return
    }

    setRecordingMockup(mockupId)
    toast.info(`Recording ${designItems.length} design${designItems.length !== 1 ? 's' : ''} × ${loops} loop${loops !== 1 ? 's' : ''}…`)

    try {
      const stream = (canvas as HTMLCanvasElement).captureStream(30)
      const recorder = new MediaRecorder(stream, mimeType ? { mimeType } : undefined)
      const chunks: BlobPart[] = []
      recorder.ondataavailable = e => { if (e.data && e.data.size > 0) chunks.push(e.data) }
      const stopped = new Promise<Blob>(resolve => {
        recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'video/webm' }))
      })

      // Every cycling design uses the SAME placement so each frame matches
      // the main mockup preview (full-size single design), not a tiny grid
      // cell. Source = the section's active design placement; if none is set
      // we fall back to the first cycling design's stored placement, then to
      // a sane default centered ~60% box.
      const activePlacement = section.activeDesignId
        ? placements[plKey(mockup.id, section.activeDesignId)]
        : undefined
      const framePlacement: Placement = activePlacement
        ?? placements[plKey(mockup.id, designItems[0].id)]
        ?? { x: 20, y: 20, w: 60, h: 60, rotation: 0 }

      const drawFrame = (idx: number) => {
        const design = designImgs[idx]
        const pl = framePlacement
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(mockupImg, 0, 0)
        ctx.save()
        ctx.globalAlpha = opacity / 100
        const x = pl.x / 100 * canvas.width, y = pl.y / 100 * canvas.height
        const w = pl.w / 100 * canvas.width,  h = pl.h / 100 * canvas.height
        ctx.translate(x + w / 2, y + h / 2)
        ctx.rotate(pl.rotation * Math.PI / 180)
        ctx.drawImage(design, -w / 2, -h / 2, w, h)
        ctx.restore()
        if (watermark && watermarkText) {
          ctx.save(); ctx.globalAlpha = 0.25; ctx.fillStyle = '#ffffff'
          ctx.font = `bold ${Math.round(canvas.width * 0.09)}px sans-serif`
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
          ctx.translate(canvas.width / 2, canvas.height / 2); ctx.rotate(-Math.PI / 6)
          ctx.fillText(watermarkText.toUpperCase(), 0, 0); ctx.restore()
        }
      }

      // Draw the first frame, start recorder, then advance with timeouts.
      drawFrame(0)
      recorder.start()
      for (let l = 0; l < loops; l++) {
        for (let i = 0; i < designItems.length; i++) {
          drawFrame(i)
          await new Promise(r => setTimeout(r, speedMs))
        }
      }
      recorder.stop()
      stream.getTracks().forEach(t => t.stop())
      const blob = await stopped

      const ext = (mimeType.startsWith('video/mp4') ? 'mp4' : 'webm')
      const safeName = mockup.name.replace(/[\\/:*?"<>|]+/g, '').slice(0, 80) || 'mockup'
      const a = document.createElement('a')
      a.href = URL.createObjectURL(blob)
      a.download = `${safeName}-video.${ext}`
      a.click()
      toast.success(`Exported ${safeName}-video.${ext}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Video export failed')
    } finally {
      setRecordingMockup(null)
    }
  }

  // Set a custom grid size (cols × rows) for the next "+ Add All" arrangement
  // on a specific mockup. Lets the user override the auto-calc with 8×8,
  // 16×8, etc. Persisted via setSections.
  const setMockupGrid = (sectionId: string, mockupId: string, cols: number, rows: number) => {
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const map = { ...(s.mockupGrid ?? {}) }
        map[mockupId] = { cols: Math.max(1, cols), rows: Math.max(1, rows) }
        return { ...s, mockupGrid: map }
      })
      dbSet('sections', '__all', next)
      return next
    })
  }

  // Swap two designs' positions within a single mockup's design list. Used by
  // the click-swap workflow — first click picks the source, second click
  // commits the swap. Also updates the placements so each design keeps the
  // grid cell of the slot it now occupies, not its previous cell.
  const swapDesignsInMockup = (sectionId: string, mockupId: string, idA: string, idB: string) => {
    if (idA === idB) return
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const list = (s.mockupDesigns?.[mockupId] ?? []).slice()
        const ia = list.indexOf(idA), ib = list.indexOf(idB)
        if (ia < 0 || ib < 0) return s
        ;[list[ia], list[ib]] = [list[ib], list[ia]]
        const map = { ...(s.mockupDesigns ?? {}), [mockupId]: list }
        return { ...s, mockupDesigns: map }
      })
      dbSet('sections', '__all', next)
      return next
    })
    // Swap placements too — the design now in slot A should use the placement
    // that was at slot A (the grid cell), and vice-versa.
    setPlacements(prev => {
      const ka = plKey(mockupId, idA), kb = plKey(mockupId, idB)
      const next = { ...prev, [ka]: prev[kb] ?? DEFAULT_PL, [kb]: prev[ka] ?? DEFAULT_PL }
      dbSet('placements', '__all', next)
      return next
    })
  }

  // Toggle a design's visibility on a specific mockup tile. Lets the user pick
  // a different design subset for each mockup in a section (e.g. designs A+B on
  // mockup 1, C+D on mockup 2, E on mockup 3).
  const toggleDesignOnMockup = (sectionId: string, mockupId: string, designId: string) => {
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const map = { ...(s.mockupDesigns ?? {}) }
        const current = map[mockupId] ?? []
        map[mockupId] = current.includes(designId)
          ? current.filter(id => id !== designId)
          : [...current, designId]
        // Ensure the design is also in the section's pool — adding to a mockup
        // implicitly assigns it to the section.
        const designIds = s.designIds.includes(designId) ? s.designIds : [...s.designIds, designId]
        const activeDesignId = s.activeDesignId ?? designId
        return { ...s, mockupDesigns: map, designIds, activeDesignId }
      })
      dbSet('sections', '__all', next)
      return next
    })
  }

  // Add every currently library-selected design to a single section in one go.
  // Used by the "Add selected →" bundle-mode bulk action.
  const addSelectedToSection = (sectionId: string, designIds: string[]) => {
    if (!designIds.length) return
    setSections(prev => {
      const next = prev.map(s => {
        if (s.id !== sectionId) return s
        const merged = [...new Set([...s.designIds, ...designIds])]
        return { ...s, designIds: merged, activeDesignId: s.activeDesignId ?? designIds[0] }
      })
      dbSet('sections', '__all', next)
      return next
    })
  }

  const removeMockupFromSection = (sectionId: string, mockupId: string) => {
    setSections(prev => {
      const next = prev.map(s => s.id === sectionId ? { ...s, mockupIds: s.mockupIds.filter(id => id !== mockupId) } : s)
      dbSet('sections', '__all', next)
      return next
    })
    saveMockups(mockups.filter(m => m.id !== mockupId))
  }

  const clearAll = async () => {
    setMockups([]); setDesigns([]); setPlacements({})
    const freshSections: SectionData[] = [
      { id: 'white', label: 'White Mockups', color: 'white', mockupIds: [], designIds: [], activeDesignId: null },
      { id: 'black', label: 'Black Mockups', color: 'black', mockupIds: [], designIds: [], activeDesignId: null },
    ]
    setSections(freshSections)
    await Promise.all([
      dbSaveArray('mockups', []),
      dbSaveArray('designs', []),
      dbSet('placements', '__all', {}),
      dbSet('composites', '__all', {}),
      dbSet('composites', '__exportedIds', []),
      dbSet('sections', '__all', freshSections),
    ])
    toast.success('Cleared all')
  }

  // ── Export ───────────────────────────────────────────────────────────────
  // Normal mode: one composite per (section design × section mockup).
  // Bundle mode: ONE composite per mockup, with every design assigned to it
  // (via mockupDesigns[mockupId]) rendered at its own placement. Matches what
  // you see on screen — no design gets exported in isolation.
  const exportBatch = async () => {
    const selectedDesigns = designs.filter(d => selectedDesignIds.has(d.id))
    if (!selectedDesigns.length) { toast.error('Select at least one design'); return }

    // Build the per-mockup job: which designs land on it, in what order.
    // Bundle mode reads section.mockupDesigns; otherwise it's one design per job
    // (replicates the original "every selected design × every mockup" matrix).
    type MockupJob = { mockup: MockupItem; designs: DesignItem[]; label: string }
    const mockupJobs: MockupJob[] = []

    for (const sec of sections) {
      for (const mId of sec.mockupIds) {
        const m = mockups.find(x => x.id === mId && x.enabled)
        if (!m) continue
        if (bundleMode) {
          // Use the per-mockup list (falls back to section.designIds when unset)
          // and filter against the user's selected export set.
          const ids = (sec.mockupDesigns?.[mId]?.length ? sec.mockupDesigns[mId] : sec.designIds)
            .filter(id => selectedDesignIds.has(id))
          const ds = ids.map(id => designs.find(d => d.id === id)).filter((d): d is DesignItem => !!d)
          if (ds.length) mockupJobs.push({ mockup: m, designs: ds, label: m.name })
        } else {
          for (const dId of sec.designIds) {
            if (!selectedDesignIds.has(dId)) continue
            const d = designs.find(x => x.id === dId)
            if (d) mockupJobs.push({ mockup: m, designs: [d], label: `${m.name}_${d.name}` })
          }
        }
      }
    }
    if (!mockupJobs.length) { toast.error('No mockups to export'); return }

    setExporting(true)
    setExportProgress({ done: 0, total: mockupJobs.length })
    // In bundle mode we key each composite by mockup.id so the gallery groups
    // by mockup; in normal mode we keep keying by design.id like before.
    const compositeMap: Record<string, Array<{ id: string; name: string; url: string }>> = {}

    try {
      let done = 0
      const loadImg = (src: string) => new Promise<HTMLImageElement>(res => { const img = new Image(); img.onload = () => res(img); img.src = src })

      for (const job of mockupJobs) {
        const mockupImg = await loadImg(job.mockup.dataUrl)
        const canvas = document.createElement('canvas')
        const ctx = canvas.getContext('2d')!
        canvas.width = mockupImg.naturalWidth; canvas.height = mockupImg.naturalHeight
        ctx.drawImage(mockupImg, 0, 0)

        // Composite every design assigned to this mockup at its own placement.
        for (const design of job.designs) {
          const p = placements[plKey(job.mockup.id, design.id)] ?? DEFAULT_PL
          const designImg = await loadImg(design.dataUrl)
          const x = p.x / 100 * canvas.width, y = p.y / 100 * canvas.height
          const w = p.w / 100 * canvas.width,  h = p.h / 100 * canvas.height
          ctx.save(); ctx.globalAlpha = opacity / 100
          ctx.translate(x + w / 2, y + h / 2); ctx.rotate(p.rotation * Math.PI / 180)
          ctx.drawImage(designImg, -w / 2, -h / 2, w, h); ctx.restore()
        }

        if (watermark && watermarkText) {
          ctx.save(); ctx.globalAlpha = 0.25; ctx.fillStyle = '#ffffff'
          ctx.font = `bold ${Math.round(canvas.width * 0.09)}px sans-serif`
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
          ctx.translate(canvas.width / 2, canvas.height / 2); ctx.rotate(-Math.PI / 6)
          ctx.fillText(watermarkText.toUpperCase(), 0, 0); ctx.restore()
        }

        // Group key: bundle = ONE entry holding every mockup so the SEO page
        // shows the bundle as a single Etsy listing with N photos. Normal mode
        // keeps the original "one entry per design" behaviour.
        const groupKey = bundleMode ? 'bundle' : job.designs[0].id
        if (!compositeMap[groupKey]) compositeMap[groupKey] = []
        compositeMap[groupKey].push({ id: job.mockup.id, name: job.label, url: canvas.toDataURL('image/jpeg', 0.88) })
        done++; setExportProgress({ done, total: mockupJobs.length })
      }
      await dbSet('composites', '__all', compositeMap)
      await dbSet('composites', '__exportedIds', Object.keys(compositeMap))
      toast.success(`Exported ${done} composite${done !== 1 ? 's' : ''}`)
      onExportDone?.()
    } catch (err) { toast.error(err instanceof Error ? err.message : 'Export failed') }
    setExporting(false)
  }

  // ── Zoom helper ───────────────────────────────────────────────────────────

  const mockupSize = Math.round(280 * zoom / 100)
  const handleZoom = (v: number) => { setZoom(v); dbSet('sections', '__zoom', v) }

  if (!mounted) return null

  // ─── Render ───────────────────────────────────────────────────────────────

  return (
    <div className="flex-1 flex flex-col overflow-hidden">

      {/* ── Top bar ── */}
      <div className="bg-[#161618] border-b border-[#2a2a2a] px-4 py-2 flex items-center gap-3 flex-wrap shrink-0">
        <button onClick={() => designFileRef.current?.click()}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors">
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
          Add Designs
        </button>
        <input ref={designFileRef} type="file" accept="image/*,.zip,application/zip" multiple className="hidden" onChange={e => { handleDesignUpload(e.target.files); e.target.value = '' }} />
        <input ref={mockupFileRef} type="file" accept="image/*" multiple className="hidden" onChange={e => { handleMockupUpload(e.target.files); e.target.value = '' }} />

        <div className="h-5 w-px bg-[#333]" />

        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">Opacity</span>
          <input type="range" min={0} max={100} value={opacity} onChange={e => setOpacity(+e.target.value)} className="w-20 accent-teal-400 cursor-pointer" />
          <span className="text-xs text-gray-400 w-8 tabular-nums">{opacity}%</span>
        </div>

        <div className="h-5 w-px bg-[#333]" />

        {/* Zoom */}
        <div className="flex items-center gap-1">
          <span className="text-xs text-gray-500">Size</span>
          <button onClick={() => handleZoom(Math.max(40, zoom - 20))}
            className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-white bg-[#1e1e20] border border-[#333] rounded text-sm font-bold">&minus;</button>
          <span className="text-xs text-gray-400 tabular-nums w-9 text-center">{zoom}%</span>
          <button onClick={() => handleZoom(Math.min(200, zoom + 20))}
            className="w-6 h-6 flex items-center justify-center text-gray-400 hover:text-white bg-[#1e1e20] border border-[#333] rounded text-sm font-bold">+</button>
        </div>

        <div className="h-5 w-px bg-[#333]" />

        <div className="flex items-center gap-2">
          <span className="text-xs text-gray-500">Watermark</span>
          <button onClick={() => setWatermark(v => !v)}
            className={`relative w-9 h-5 rounded-full transition-colors ${watermark ? 'bg-teal-500' : 'bg-[#333]'}`}>
            <span className={`absolute top-0.5 w-4 h-4 bg-white rounded-full shadow transition-all ${watermark ? 'left-4' : 'left-0.5'}`} />
          </button>
        </div>

        <div className="flex-1" />

        <button onClick={clearAll}
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-red-500/10 border border-red-500/30 text-red-400 hover:bg-red-500/20 transition-colors">
          Clear All
        </button>

        <button onClick={exportBatch} disabled={exporting}
          className="flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-xs font-bold bg-teal-500 hover:bg-teal-400 text-black transition-colors disabled:opacity-50">
          {exporting ? (
            <><div className="w-3.5 h-3.5 border-2 border-black/30 border-t-black rounded-full animate-spin" />{exportProgress.done}/{exportProgress.total}</>
          ) : 'Export Batch'}
        </button>
      </div>

      {/* ── Design picker strip (for export selection) ── */}
      {designs.length > 0 && (
        <div className="bg-[#0f0f11] border-b border-[#2a2a2a] px-4 py-2 flex items-center gap-2 overflow-x-auto shrink-0">
          <div className="flex flex-col shrink-0 mr-1 gap-0.5">
            <span className="text-[10px] text-gray-500 uppercase tracking-wide leading-tight">Designs</span>
            <div className="flex items-center gap-1">
              <button onClick={() => setSelectedDesignIds(new Set(designs.map(d => d.id)))}
                className="text-[9px] text-teal-500 hover:text-teal-300 transition-colors leading-tight">All</button>
              <span className="text-[9px] text-gray-700">&middot;</span>
              <button onClick={() => setSelectedDesignIds(new Set())}
                className="text-[9px] text-gray-500 hover:text-gray-300 transition-colors leading-tight">None</button>
            </div>
            <span className="text-[9px] text-gray-600 leading-tight">{selectedDesignIds.size}/{designs.length} for export</span>
          </div>


          {/* Bundle Mode toggle + bulk actions. Always visible so user can spot it. */}
          <div className="flex flex-col shrink-0 mr-1 gap-1">
            <button
              onClick={() => setBundleMode(v => !v)}
              title={bundleMode ? 'Click to leave bundle mode' : 'Bundle mode: bulk-add selected designs to a section, and move designs between sections with arrow buttons'}
              className={`px-2 py-1 rounded-md text-[10px] font-bold border transition-colors leading-tight ${
                bundleMode
                  ? 'bg-purple-600 text-white border-purple-500'
                  : 'bg-[#1e1e20] text-gray-400 border-[#333] hover:text-white hover:border-[#555]'
              }`}>
              {bundleMode ? '✓ Bundle ON' : 'Enable Bundle'}
            </button>
            {bundleMode && selectedDesignIds.size > 0 && (
              <div className="flex items-center gap-1">
                {sections.map(s => (
                  <button key={s.id}
                    onClick={() => addSelectedToSection(s.id, [...selectedDesignIds])}
                    title={`Add ${selectedDesignIds.size} selected design${selectedDesignIds.size !== 1 ? 's' : ''} to ${s.label}`}
                    className={`px-1.5 py-0.5 rounded text-[9px] font-semibold transition-colors ${
                      s.color === 'white'
                        ? 'bg-gray-200 text-gray-900 hover:bg-white'
                        : 'bg-gray-900 text-gray-100 border border-gray-700 hover:bg-black'
                    }`}>
                    + {s.label}
                  </button>
                ))}
              </div>
            )}
          </div>
          {designs.map((d, idx) => {
            const isSelected = selectedDesignIds.has(d.id)
            return (
              <div key={d.id} className="relative group shrink-0">
                <button
                  onClick={() => setSelectedDesignIds(prev => {
                    const next = new Set(prev)
                    next.has(d.id) ? next.delete(d.id) : next.add(d.id)
                    return next
                  })}
                  title={`${isSelected ? 'Deselect' : 'Select'} "${d.name}" (position ${idx + 1})`}
                  className={`w-14 h-14 rounded-lg overflow-hidden border-2 transition-all block ${
                    isSelected ? 'border-teal-400 shadow-[0_0_8px_rgba(45,212,191,0.35)]' : 'border-[#333] opacity-40 hover:opacity-70'
                  }`}
                  style={{ background: 'repeating-conic-gradient(#222 0% 25%, #1a1a1a 0% 50%) 0 0 / 8px 8px' }}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={d.dataUrl} alt={d.name} className="w-full h-full object-contain" draggable={false} />
                </button>
                {isSelected && (
                  <div className="absolute -top-1 -right-1 w-4 h-4 bg-teal-400 rounded-full flex items-center justify-center pointer-events-none">
                    <svg className="w-2.5 h-2.5 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                  </div>
                )}
                {/* Position badge — useful when reordering with ◀ ▶. */}
                <div className="absolute -top-1 -left-1 min-w-[14px] h-3.5 px-1 bg-black/80 text-white text-[8px] font-bold rounded-sm flex items-center justify-center pointer-events-none">
                  {idx + 1}
                </div>
                {/* Reorder ◀ ▶ — visible on hover, disabled at the ends. */}
                <button
                  onClick={e => { e.stopPropagation(); moveDesign(d.id, -1) }}
                  disabled={idx === 0}
                  title="Move left"
                  className="absolute bottom-0 left-0 w-3.5 h-3.5 bg-black/70 text-white text-[9px] flex items-center justify-center rounded-tr opacity-0 group-hover:opacity-100 hover:bg-black disabled:opacity-0 transition-opacity">◀</button>
                <button
                  onClick={e => { e.stopPropagation(); moveDesign(d.id, 1) }}
                  disabled={idx === designs.length - 1}
                  title="Move right"
                  className="absolute bottom-0 right-0 w-3.5 h-3.5 bg-black/70 text-white text-[9px] flex items-center justify-center rounded-tl opacity-0 group-hover:opacity-100 hover:bg-black disabled:opacity-0 transition-opacity">▶</button>
                <button onClick={e => { e.stopPropagation(); const next = designs.filter(x => x.id !== d.id); saveDesigns(next); setSelectedDesignIds(prev => { const s = new Set(prev); s.delete(d.id); return s }) }}
                  title="Delete design"
                  className="absolute top-0 right-0 w-4 h-4 bg-red-500 text-white text-[9px] flex items-center justify-center rounded-full opacity-0 group-hover:opacity-100 transition-opacity">&times;</button>
              </div>
            )
          })}
          <button onClick={() => designFileRef.current?.click()}
            className="w-14 h-14 rounded-lg border-2 border-dashed border-[#333] flex items-center justify-center text-gray-600 hover:text-gray-400 hover:border-[#555] transition-colors shrink-0">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
          </button>

          {/* Trim controls — scans alpha channel, crops transparent margins so
              every design fills its frame edge-to-edge. */}
          {designs.length > 0 && (
            <div className="flex flex-col shrink-0 ml-1 gap-1">
              <button
                onClick={trimAllDesignsInPlace}
                disabled={trimming || padding}
                title="Crop transparent edges from every design in the library (in place — overwrites stored copies)"
                className="px-2 py-1 rounded-md text-[10px] font-bold border border-[#333] bg-[#1e1e20] text-gray-200 hover:bg-[#2a2a2a] disabled:opacity-40 transition-colors flex items-center gap-1.5">
                {trimming ? (
                  <div className="w-3 h-3 border-2 border-gray-500 border-t-teal-400 rounded-full animate-spin" />
                ) : (
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M14.121 14.121L18 18m-3.879-3.879a3 3 0 10-4.243-4.243m4.243 4.243L18 18m-7.879-7.879L6 6m4.121 4.121a3 3 0 11-4.243 4.243M10.121 10.121L6 6m4.121 4.121l4.243-4.243M14.364 9.636L18 6" /></svg>
                )}
                Trim All
              </button>
              <button
                onClick={downloadTrimmedZip}
                disabled={trimming || padding}
                title="Trim every design + download as a single ZIP with original filenames"
                className="px-2 py-1 rounded-md text-[10px] font-bold border border-teal-500/40 bg-teal-500/10 text-teal-300 hover:bg-teal-500/20 disabled:opacity-40 transition-colors flex items-center gap-1.5">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                Trim + ZIP
              </button>
            </div>
          )}

          {/* Pad-bottom controls — appends transparent rows beneath every
              design (-gravity north -splice 0x<px>). Protects designs from
              text overlap in grid layouts. */}
          {designs.length > 0 && (
            <div className="flex flex-col shrink-0 ml-1 gap-1">
              <div className="flex items-center gap-1">
                <span className="text-[9px] text-gray-500">Pad</span>
                <input
                  type="number"
                  min={1}
                  max={2000}
                  value={padBottomPx}
                  onChange={e => setPadBottomPx(Math.max(1, parseInt(e.target.value, 10) || 0))}
                  title="Pixels of transparent space to add at the bottom"
                  className="w-10 bg-[#1a1a1c] border border-[#333] rounded px-1 py-0.5 text-[9px] text-gray-200 text-center focus:outline-none focus:border-amber-500" />
                <span className="text-[9px] text-gray-500">px</span>
              </div>
              <button
                onClick={padAllDesignsInPlace}
                disabled={trimming || padding}
                title={`Add ${padBottomPx}px of transparent padding to the bottom of every design (in place)`}
                className="px-2 py-1 rounded-md text-[10px] font-bold border border-[#333] bg-[#1e1e20] text-gray-200 hover:bg-[#2a2a2a] disabled:opacity-40 transition-colors flex items-center gap-1.5">
                {padding ? (
                  <div className="w-3 h-3 border-2 border-gray-500 border-t-amber-400 rounded-full animate-spin" />
                ) : (
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 14l-7 7m0 0l-7-7m7 7V3" /></svg>
                )}
                Pad Bottom
              </button>
              <button
                onClick={downloadPaddedZip}
                disabled={trimming || padding}
                title={`Pad every design by ${padBottomPx}px + download as a single ZIP with original filenames`}
                className="px-2 py-1 rounded-md text-[10px] font-bold border border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20 disabled:opacity-40 transition-colors flex items-center gap-1.5">
                <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                Pad + ZIP
              </button>
            </div>
          )}
        </div>
      )}

      {/* ── Pick first N counter — own row below the design library so it
          doesn't crowd the toolbar or the + Add Designs rectangle. ── */}
      {designs.length > 0 && (
        <div className="bg-[#0f0f11] border-b border-[#2a2a2a] px-4 py-1.5 flex items-center gap-3 shrink-0">
          <span className="text-[10px] text-gray-500 uppercase tracking-wide">Pick first</span>
          <input
            type="number"
            min={1}
            max={16}
            defaultValue={Math.min(selectedDesignIds.size || 1, 16)}
            onChange={e => {
              const n = Math.max(1, Math.min(16, parseInt(e.target.value, 10) || 1))
              pickFirstNDesigns(n)
            }}
            className="w-12 bg-[#1a1a1c] border border-[#333] rounded text-xs text-gray-200 text-center py-0.5 focus:outline-none focus:border-teal-500"
            title="Select the first N designs from the library (1–16)"
          />
          <span className="text-[10px] text-gray-500">of {Math.min(designs.length, 16)} — use ◀ ▶ on tiles to reorder</span>
        </div>
      )}

      {/* ── Sections ── */}
      <div className="flex-1 overflow-y-auto">
        {sections.map(section => {
          const sectionMockups = section.mockupIds.map(id => mockups.find(m => m.id === id)).filter(Boolean) as MockupItem[]
          const activeDesign = designs.find(d => d.id === section.activeDesignId) ?? null
          const sectionDesignCount = section.designIds.length

          return (
            <div key={section.id} className="border-b border-[#2a2a2a]">
              {/* Section header */}
              <div className="flex items-center gap-3 px-4 py-2 bg-[#131315]">
                <div className={`w-4 h-4 rounded-sm border ${section.color === 'white' ? 'bg-gray-200 border-gray-400' : 'bg-gray-900 border-gray-600'}`} />
                <span className="text-xs font-bold text-gray-300 uppercase tracking-wider">{section.label}</span>

                <span className="text-[10px] text-gray-600">Designs:</span>
                {/* Design multi-select for this section */}
                <div className="flex items-center gap-1">
                  {designs.map(d => {
                    const inSection = section.designIds.includes(d.id)
                    const isActive = section.activeDesignId === d.id
                    return (
                      <div key={d.id} className="relative">
                        <button
                          onClick={() => toggleDesignInSection(section.id, d.id)}
                          onDoubleClick={() => { if (inSection) setActiveSectionDesign(section.id, d.id) }}
                          title={inSection ? `Click to remove "${d.name}"  •  Double-click to edit placement` : `Click to add "${d.name}"`}
                          className={`w-7 h-7 rounded-md overflow-hidden border-2 transition-all ${
                            isActive ? 'border-teal-400 ring-2 ring-teal-400/40' :
                            inSection ? 'border-green-500 ring-1 ring-green-500/30' :
                            'border-[#333] opacity-40 hover:opacity-100 hover:border-[#555]'
                          }`}
                          style={{ background: 'repeating-conic-gradient(#222 0% 25%, #1a1a1a 0% 50%) 0 0 / 6px 6px' }}>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={d.dataUrl} alt={d.name} className="w-full h-full object-contain" draggable={false} />
                        </button>
                        {inSection && (
                          <div className={`absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full flex items-center justify-center pointer-events-none ${
                            isActive ? 'bg-teal-400' : 'bg-green-500'
                          }`}>
                            <svg className="w-2 h-2 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>
                          </div>
                        )}
                        {/* Bundle-mode: arrow button to move this design to the OTHER section.
                            Hidden when not in bundle mode or when this design isn't in the section. */}
                        {bundleMode && inSection && (() => {
                          const otherSection = sections.find(s => s.id !== section.id)
                          if (!otherSection) return null
                          return (
                            <button
                              onClick={e => { e.stopPropagation(); moveDesignBetweenSections(d.id, section.id, otherSection.id) }}
                              title={`Move "${d.name}" → ${otherSection.label}`}
                              className="absolute -bottom-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-purple-500 text-white flex items-center justify-center hover:bg-purple-400 transition-colors"
                              style={{ fontSize: 8 }}>
                              →
                            </button>
                          )
                        })()}
                      </div>
                    )
                  })}
                  {designs.length === 0 && <span className="text-[10px] text-amber-500 italic">add designs first</span>}
                </div>

                {/* Active design switcher (tabs for assigned designs) */}
                {sectionDesignCount > 1 && (
                  <>
                    <div className="h-4 w-px bg-[#333]" />
                    <div className="flex items-center gap-0.5">
                      <span className="text-[9px] text-gray-600 mr-1">Editing:</span>
                      {section.designIds.map(dId => {
                        const d = designs.find(x => x.id === dId)
                        if (!d) return null
                        return (
                          <button key={dId} onClick={() => setActiveSectionDesign(section.id, dId)}
                            className={`px-1.5 py-0.5 rounded text-[9px] font-medium transition-colors ${
                              section.activeDesignId === dId ? 'bg-teal-500/20 text-teal-300' : 'text-gray-500 hover:text-gray-300'
                            }`}>
                            {d.name.slice(0, 12)}
                          </button>
                        )
                      })}
                    </div>
                  </>
                )}

                <span className="text-[10px] text-gray-600">{sectionDesignCount} design{sectionDesignCount !== 1 ? 's' : ''}</span>

                <div className="flex-1" />

                <button onClick={() => { uploadTargetSection.current = section.id; mockupFileRef.current?.click() }}
                  className="flex items-center gap-1 px-2 py-1 rounded-lg text-[10px] font-semibold bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors">
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" /></svg>
                  Add Mockups
                </button>
              </div>

              {/* Mockups row — inline editable */}
              <div className="px-4 py-4 overflow-x-auto">
                <div className="flex items-start gap-4">
                  {sectionMockups.map(mockup => {
                    // In bundle mode, each mockup can show its own per-mockup
                    // subset of designs. Outside bundle mode (and when no per-
                    // mockup list is set) fall back to just the section's
                    // active design — preserves the original single-design UX.
                    const perMockup = section.mockupDesigns?.[mockup.id] ?? []
                    const videoCfg = section.videoMockups?.[mockup.id]
                    const videoEnabled = !!videoCfg?.enabled
                    const videoSpeed = videoCfg?.speedMs ?? DEFAULT_VIDEO_SPEED_MS
                    // Filter perMockup to existing designs once — used by both
                    // the static grid render and the video cycling render.
                    const validIdSet = new Set(designs.map(d => d.id))
                    const perMockupValid = perMockup.filter(id => validIdSet.has(id))
                    // Video mode shows ONE design at a time, cycling. Static
                    // bundle mode shows every assigned design simultaneously.
                    let renderedDesignIds: string[]
                    if (videoEnabled && perMockupValid.length > 0) {
                      const idx = (cycleIndex[mockup.id] ?? 0) % perMockupValid.length
                      renderedDesignIds = [perMockupValid[idx]]
                    } else if (bundleMode && perMockupValid.length) {
                      renderedDesignIds = perMockupValid
                    } else {
                      renderedDesignIds = activeDesign ? [activeDesign.id] : []
                    }
                    const renderedDesigns = renderedDesignIds
                      .map(id => designs.find(d => d.id === id))
                      .filter((d): d is DesignItem => !!d)
                    return (
                      <div key={mockup.id} className="shrink-0 group" style={{ width: mockupSize }}>
                        {/* Mockup card — directly editable */}
                        <div
                          ref={el => { mockupRefs.current[mockup.id] = el }}
                          className="relative select-none overflow-hidden rounded-xl border-2 border-[#2a2a2a] hover:border-teal-500/40 transition-colors"
                          style={{ width: mockupSize, height: mockupSize }}>

                          {/* Mockup image */}
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={mockup.dataUrl} alt={mockup.name} className="w-full h-full object-contain pointer-events-none" draggable={false} />

                          {/* Design overlays — render every design assigned to this mockup.
                              The section's activeDesignId gets resize/rotate handles; the
                              others render statically so the user can preview the layout.
                              In video mode every cycling design shares the SAME placement
                              (the section's active design placement) so each slide appears
                              at the full-size "main preview" frame, not as a tiny grid cell. */}
                          {(() => {
                            const videoFramePlacement = videoEnabled && section.activeDesignId
                              ? (placements[plKey(mockup.id, section.activeDesignId)] ?? DEFAULT_PL)
                              : null
                            return renderedDesigns.map(d => {
                              const pl = videoFramePlacement ?? placements[plKey(mockup.id, d.id)] ?? DEFAULT_PL
                              const isEditable = d.id === section.activeDesignId
                            if (!isEditable) {
                              return (
                                <div key={d.id}
                                  onMouseDown={e => { e.stopPropagation(); setActiveSectionDesign(section.id, d.id) }}
                                  title={`Click to edit "${d.name}"`}
                                  className="absolute pointer-events-auto cursor-pointer"
                                  style={{
                                    left: `${pl.x}%`, top: `${pl.y}%`,
                                    width: `${pl.w}%`, height: `${pl.h}%`,
                                    transform: `rotate(${pl.rotation}deg)`,
                                    transformOrigin: 'center',
                                    opacity: opacity / 100,
                                    zIndex: 5,
                                  }}>
                                  {/* In bundle mode the placement is a grid cell — stretch to fill
                                      (matches the export's drawImage behavior). In normal mode keep
                                      object-contain so a single design stays centered with its
                                      natural aspect ratio. */}
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img src={d.dataUrl} alt="" className={`w-full h-full ${bundleMode ? 'object-fill' : 'object-contain'} pointer-events-none`} draggable={false} />
                                </div>
                              )
                            }
                            // Editable (active) design — full handles
                            return (
                              <div key={d.id}
                                onMouseDown={e => startDrag(e, 'move', mockup.id, d.id)}
                                className="absolute cursor-move"
                                style={{
                                  left: `${pl.x}%`, top: `${pl.y}%`,
                                  width: `${pl.w}%`, height: `${pl.h}%`,
                                  transform: `rotate(${pl.rotation}deg)`,
                                  transformOrigin: 'center',
                                  opacity: opacity / 100,
                                  zIndex: 10,
                                }}>
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={d.dataUrl} alt="" className={`w-full h-full ${bundleMode ? 'object-fill' : 'object-contain'} pointer-events-none`} draggable={false} />
                                <div className="absolute inset-0 border border-teal-400/60 rounded pointer-events-none" />

                                {/* Rotate handle */}
                                <div className="absolute pointer-events-none" style={{ left: '50%', top: -16, width: 1, height: 16, background: 'rgba(45,212,191,0.5)', transform: 'translateX(-50%)' }} />
                                <div onMouseDown={e => { e.stopPropagation(); startDrag(e, 'rotate', mockup.id, d.id) }}
                                  className="absolute w-5 h-5 bg-[#161618] border-2 border-teal-400 rounded-full cursor-grab flex items-center justify-center hover:bg-teal-900"
                                  style={{ top: -24, left: '50%', transform: 'translateX(-50%)', pointerEvents: 'all', zIndex: 20 }}>
                                  <svg className="w-2.5 h-2.5 text-teal-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9" /></svg>
                                </div>

                                {/* Corner resize handles */}
                                {([
                                  { id: 'resize-tl' as HandleType, top: -4, left: -4, cursor: 'nwse-resize' },
                                  { id: 'resize-tr' as HandleType, top: -4, right: -4, cursor: 'nesw-resize' },
                                  { id: 'resize-bl' as HandleType, bottom: -4, left: -4, cursor: 'nesw-resize' },
                                  { id: 'resize-br' as HandleType, bottom: -4, right: -4, cursor: 'nwse-resize' },
                                ]).map(h => (
                                  <div key={h.id}
                                    onMouseDown={e => { e.stopPropagation(); startDrag(e, h.id, mockup.id, d.id) }}
                                    className="absolute w-2.5 h-2.5 bg-teal-400 border border-black rounded-sm hover:bg-white transition-colors"
                                    style={{ cursor: h.cursor, pointerEvents: 'all', zIndex: 20,
                                      top: (h as {top?: number}).top, bottom: (h as {bottom?: number}).bottom,
                                      left: (h as {left?: number}).left, right: (h as {right?: number}).right }} />
                                ))}
                              </div>
                            )
                          })
                          })()}

                          {/* No design hint */}
                          {sectionDesignCount === 0 && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                              <span className="text-[10px] text-amber-400/80 bg-black/50 px-2 py-1 rounded-lg">No design</span>
                            </div>
                          )}

                          {/* Watermark */}
                          {watermark && watermarkText && (
                            <div className="absolute inset-0 flex items-center justify-center pointer-events-none overflow-hidden" style={{ zIndex: 15 }}>
                              <span className="text-white font-black tracking-widest select-none"
                                style={{ fontSize: `${mockupSize * 0.08}px`, opacity: 0.18, transform: 'rotate(-20deg)', whiteSpace: 'nowrap' }}>
                                {watermarkText.toUpperCase()}
                              </span>
                            </div>
                          )}

                          {/* Enable checkbox */}
                          <button
                            onClick={() => saveMockups(mockups.map(m => m.id === mockup.id ? { ...m, enabled: !m.enabled } : m))}
                            className={`absolute top-2 left-2 w-5 h-5 rounded-md border-2 flex items-center justify-center transition-colors z-20 ${
                              mockup.enabled ? 'bg-teal-500 border-teal-500' : 'border-white/40 bg-black/50'
                            }`}>
                            {mockup.enabled && <svg className="w-3 h-3 text-black" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" /></svg>}
                          </button>

                          {/* Delete */}
                          <button
                            onClick={() => removeMockupFromSection(section.id, mockup.id)}
                            className="absolute top-2 right-2 w-5 h-5 bg-red-500/80 text-white text-[10px] rounded-md flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity z-20">&times;</button>
                        </div>

                        {/* Name */}
                        <p className="text-[10px] text-gray-500 text-center mt-1.5 truncate">{mockup.name}</p>

                        {/* Bundle-mode per-mockup design picker. Three controls:
                            • "+ Add All (N)" — drops the first N designs into a grid
                            • "How many" — limit N (default = section design count)
                            • Grid: cols × rows — override the auto-square layout
                            Each thumbnail click toggles in/out. Clicking a tile in
                            the bottom strip while another is already selected swaps
                            the two positions in the per-mockup list. */}
                        {bundleMode && section.designIds.length > 0 && (() => {
                          // Filter to only designIds that still exist in the library.
                          // Stale references (from deleted designs) would otherwise inflate
                          // every counter and break "+ Add All".
                          const libIds = new Set(designs.map(d => d.id))
                          const validIds = section.designIds.filter(id => libIds.has(id))
                          const perMockup = (section.mockupDesigns?.[mockup.id] ?? []).filter(id => libIds.has(id))
                          const perMockupSet = new Set(perMockup)
                          const grid = section.mockupGrid?.[mockup.id]
                          const currentCols = grid?.cols ?? Math.ceil(Math.sqrt(validIds.length))
                          const currentRows = grid?.rows ?? Math.ceil(validIds.length / currentCols)
                          // Track how many designs the "Add All" should pull in.
                          // We don't need React state per mockup — read from a
                          // dataset attribute on the input directly.
                          return (
                            <div className="mt-1 bg-[#0f0f11] border border-[#2a2a2a] rounded-md p-1 space-y-1">
                              <button
                                onClick={() => {
                                  const fromInput = document.getElementById(`from-${mockup.id}`) as HTMLInputElement | null
                                  const toInput = document.getElementById(`to-${mockup.id}`) as HTMLInputElement | null
                                  const from = fromInput?.value ? Math.max(1, parseInt(fromInput.value, 10) || 1) : 1
                                  const to = toInput?.value ? Math.max(from, parseInt(toInput.value, 10) || validIds.length) : validIds.length
                                  addAllDesignsToMockup(section.id, mockup.id, from, to)
                                }}
                                title={`Place designs in the chosen range on this mockup in a ${currentCols}×${currentRows} grid`}
                                className="w-full px-2 py-1 rounded text-[10px] font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors">
                                + Add All ({validIds.length})
                              </button>

                              {/* From / to range + grid size controls. Designs are
                                  1-indexed in library order, inclusive on both ends. */}
                              <div className="flex items-center gap-1 text-[9px] text-gray-400">
                                <span>From:</span>
                                <input id={`from-${mockup.id}`} type="number" min={1}
                                  defaultValue={1}
                                  placeholder="1"
                                  title="Start index (1-based, inclusive)"
                                  className="w-10 bg-[#1a1a1c] border border-[#333] rounded px-1 py-0.5 text-[10px] text-gray-200 text-center focus:outline-none focus:border-purple-500" />
                                <span>to:</span>
                                <input id={`to-${mockup.id}`} type="number" min={1}
                                  defaultValue={validIds.length}
                                  placeholder="end"
                                  title="End index (1-based, inclusive) — clamps to library size"
                                  className="w-10 bg-[#1a1a1c] border border-[#333] rounded px-1 py-0.5 text-[10px] text-gray-200 text-center focus:outline-none focus:border-purple-500" />
                                <span className="ml-1">Grid:</span>
                                <input type="number" min={1} max={32}
                                  defaultValue={currentCols}
                                  onChange={e => setMockupGrid(section.id, mockup.id, parseInt(e.target.value, 10) || 1, currentRows)}
                                  title="Columns"
                                  className="w-8 bg-[#1a1a1c] border border-[#333] rounded px-1 py-0.5 text-[10px] text-gray-200 text-center focus:outline-none focus:border-purple-500" />
                                <span>×</span>
                                <input type="number" min={1} max={32}
                                  defaultValue={currentRows}
                                  onChange={e => setMockupGrid(section.id, mockup.id, currentCols, parseInt(e.target.value, 10) || 1)}
                                  title="Rows"
                                  className="w-8 bg-[#1a1a1c] border border-[#333] rounded px-1 py-0.5 text-[10px] text-gray-200 text-center focus:outline-none focus:border-purple-500" />
                              </div>

                              {/* Hint while a swap is pending */}
                              {swapSource?.mockupId === mockup.id && (
                                <div className="px-1 py-0.5 rounded bg-amber-500/10 border border-amber-500/40 text-[9px] text-amber-300 text-center">
                                  Click another design to swap, or click the same to cancel
                                </div>
                              )}

                              {/* Video mode panel — toggle + speed slider + export.
                                  Everything is local: <canvas> + MediaRecorder, no APIs. */}
                              <div className="flex flex-col gap-1 pt-1 border-t border-[#2a2a2a]">
                                <div className="flex items-center gap-1.5">
                                  <button
                                    onClick={() => toggleVideoMockup(section.id, mockup.id)}
                                    title="Cycle designs on this mockup as a video (preview + export)"
                                    className={`px-1.5 py-0.5 rounded text-[9px] font-bold border transition-colors ${
                                      videoEnabled
                                        ? 'bg-rose-600 text-white border-rose-500'
                                        : 'bg-[#1e1e20] text-gray-400 border-[#333] hover:text-white hover:border-[#555]'
                                    }`}>
                                    {videoEnabled ? '● Video ON' : 'Enable Video'}
                                  </button>
                                  {videoEnabled && (
                                    <button
                                      onClick={() => exportMockupVideo(section.id, mockup.id, 1)}
                                      disabled={recordingMockup === mockup.id}
                                      title="Render the cycling sequence as a downloadable video (webm/mp4)"
                                      className="px-1.5 py-0.5 rounded text-[9px] font-bold bg-rose-500/15 border border-rose-500/40 text-rose-300 hover:bg-rose-500/25 disabled:opacity-40 transition-colors flex items-center gap-1">
                                      {recordingMockup === mockup.id ? (
                                        <>
                                          <div className="w-2.5 h-2.5 border-2 border-rose-300/40 border-t-rose-300 rounded-full animate-spin" />
                                          Recording…
                                        </>
                                      ) : (
                                        <>⬇ Export Video</>
                                      )}
                                    </button>
                                  )}
                                </div>
                                {videoEnabled && (
                                  <div className="flex items-center gap-1 text-[9px] text-gray-400">
                                    <span>Speed:</span>
                                    <input
                                      type="range"
                                      min={200}
                                      max={3000}
                                      step={50}
                                      value={videoSpeed}
                                      onChange={e => setVideoSpeed(section.id, mockup.id, parseInt(e.target.value, 10))}
                                      title="Time each design is shown — drag for instant preview update"
                                      className="flex-1 accent-rose-500"
                                    />
                                    <span className="tabular-nums w-12 text-right">{(videoSpeed / 1000).toFixed(2)}s</span>
                                  </div>
                                )}
                              </div>

                              <div className="flex flex-wrap gap-1 justify-center">
                                {validIds.map(dId => {
                                  const d = designs.find(x => x.id === dId)
                                  if (!d) return null
                                  const on = perMockupSet.has(dId)
                                  const isSwapSource = swapSource?.mockupId === mockup.id && swapSource.designId === dId
                                  return (
                                    <div key={dId} className="relative group">
                                    <button
                                      onClick={() => {
                                        // Click-swap workflow takes precedence when this
                                        // design is in the per-mockup list:
                                        // • No swap pending → start one
                                        // • Same tile → cancel
                                        // • Different tile (both in mockup) → swap & clear
                                        if (on) {
                                          if (!swapSource || swapSource.mockupId !== mockup.id) {
                                            setSwapSource({ mockupId: mockup.id, designId: dId })
                                            return
                                          }
                                          if (swapSource.designId === dId) {
                                            setSwapSource(null)
                                            return
                                          }
                                          swapDesignsInMockup(section.id, mockup.id, swapSource.designId, dId)
                                          setSwapSource(null)
                                          return
                                        }
                                        // Not yet on this mockup → toggle in.
                                        toggleDesignOnMockup(section.id, mockup.id, dId)
                                      }}
                                      title={
                                        isSwapSource ? 'Selected — click another to swap' :
                                        on ? `Click to start swap with "${d.name}"  ·  shift-click would toggle` :
                                        `Click to add "${d.name}" to this mockup`
                                      }
                                      className={`w-6 h-6 rounded overflow-hidden border-2 transition-all ${
                                        isSwapSource ? 'border-amber-400 ring-1 ring-amber-400/60' :
                                        on ? 'border-purple-400 ring-1 ring-purple-400/40' :
                                        'border-[#333] opacity-40 hover:opacity-100'
                                      }`}
                                      style={{ background: 'repeating-conic-gradient(#222 0% 25%, #1a1a1a 0% 50%) 0 0 / 4px 4px' }}>
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img src={d.dataUrl} alt={d.name} className="w-full h-full object-contain" draggable={false} />
                                    </button>
                                    {/* Per-design × — visible on hover, only when the design is
                                        actually placed on this mockup. Removes from THIS mockup
                                        only; the design stays in the library / section pool. */}
                                    {on && (
                                      <button
                                        onClick={e => { e.stopPropagation(); removeDesignFromMockup(section.id, mockup.id, dId); if (swapSource?.designId === dId) setSwapSource(null) }}
                                        title={`Remove "${d.name}" from this mockup`}
                                        className="absolute -top-1 -right-1 w-3.5 h-3.5 bg-red-500 text-white text-[9px] rounded-full flex items-center justify-center opacity-0 group-hover:opacity-100 transition-opacity">×</button>
                                    )}
                                    </div>
                                  )
                                })}
                              </div>
                            </div>
                          )
                        })()}
                      </div>
                    )
                  })}

                  {/* Add mockup */}
                  <button onClick={() => { uploadTargetSection.current = section.id; mockupFileRef.current?.click() }}
                    className="shrink-0 rounded-xl border-2 border-dashed border-[#333] flex flex-col items-center justify-center gap-2 text-gray-600 hover:text-gray-400 hover:border-[#555] transition-colors"
                    style={{ width: mockupSize, height: mockupSize }}>
                    <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M12 4v16m8-8H4" /></svg>
                    <span className="text-[10px]">Add Mockup</span>
                  </button>
                </div>
              </div>
            </div>
          )
        })}

        {/* Empty state */}
        {mockups.length === 0 && designs.length === 0 && (
          <div className="flex flex-col items-center justify-center py-20 gap-5">
            <div className="w-24 h-24 rounded-2xl bg-[#161618] border border-[#2a2a2a] flex items-center justify-center">
              <svg className="w-10 h-10 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
            </div>
            <div className="text-center">
              <p className="text-gray-300 font-semibold text-lg">Get started</p>
              <p className="text-gray-600 text-sm mt-1">Add designs, then upload mockups to each section</p>
            </div>
            <div className="flex gap-3">
              <button onClick={() => designFileRef.current?.click()}
                className="px-5 py-2.5 rounded-xl bg-teal-500 hover:bg-teal-400 text-black text-sm font-bold transition-colors">
                Add Designs
              </button>
              <button onClick={() => { uploadTargetSection.current = 'white'; mockupFileRef.current?.click() }}
                className="px-5 py-2.5 rounded-xl bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] text-sm font-medium transition-colors">
                Add Mockups
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
