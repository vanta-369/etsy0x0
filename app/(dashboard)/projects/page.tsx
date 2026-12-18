'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useRouter } from 'next/navigation'
import { useDropzone } from 'react-dropzone'
import { toast } from 'sonner'
import MockupsEmbed from '@/components/MockupsEmbed'
import SeoListingEmbed from '@/components/SeoListingEmbed'
import StudioTools from '@/components/studio/StudioTools'
import { pullImageFromCell, isProductPageUrl, titleFromImportRow } from '@/lib/imports/product-urls'

// ─── Types ───────────────────────────────────────────────────────────────────

type Step = 'upload' | 'grid' | 'transform' | 'results' | 'studio' | 'mockups' | 'seo'

interface GridItem {
  id: string
  url: string
  imageUrl: string | null
  status: 'pending' | 'scraping' | 'done' | 'failed'
  error: string | null
  title: string
  // Posted-time metadata parsed from CSVs that include a "12 hours ago"-style column.
  // postedAgo is the raw display string; postedAgoHours is the parsed numeric age
  // (in hours) used for sorting/filtering. Both null when the CSV had no time column.
  postedAgo?: string | null
  postedAgoHours?: number | null
  // For Amazon imports — the raw design PNG extracted from the composite mockup URL.
  // Present only when the composite "_CLa%7C<w>,<h>%7C<file>.png%7C…" pattern was found.
  designPngUrl?: string | null
  // Amazon product metadata. Populated by the JSON import path (LinkMyNiche /
  // ProductPinner exports). Each may be null if absent in source.
  amzMeta?: {
    price?: string | null     // "$16.99"
    bsr?: number | null       // Best-seller rank (lower = more popular)
    brand?: string | null     // "SANRIO" / "AnnArborT shirtCo"
    score?: number | null     // Niche score (higher = better opportunity)
    reviews?: number | null
    ratings?: number | null
    badge?: string | null
    asin?: string | null
    date?: string | null      // Date first available (raw string)
  }
  // Present only when this item came from a Twitter/X excel upload.
  xMeta?: XMeta
}

// Extract a 10-character Amazon ASIN from any of the URL forms Amazon uses:
//   /dp/<ASIN>          (bare, tierpod export style)
//   /dp/<ASIN>/...      (with trailing slash + path)
//   /Product-Name/dp/<ASIN>
//   /gp/product/<ASIN>
//   /gp/aw/d/<ASIN>     (mobile)
// Returns null when the URL doesn't carry an Amazon product identifier.
function extractAsin(url: string): string | null {
  if (!url) return null
  const m = url.match(/\/(?:dp|gp\/product|gp\/aw\/d)\/([A-Z0-9]{10})(?:[/?#]|$)/i)
  return m ? m[1].toUpperCase() : null
}

const isAmazonProductUrl = (url: string): boolean =>
  /^https?:\/\/(?:www\.|m\.)?amazon\.[a-z.]+\//i.test(url) && extractAsin(url) !== null

// Extract a clean direct image URL from any Amazon CDN URL. Two cases:
//
// Case 1 — composite URL (Merch products, `…_CLa|<W>,<H>|<file>.png|…`)
//   The design file sits between the 2nd and 3rd `|` markers after `_CLa`.
//   In raw URLs these markers are `%7C` (URL-encoded) and dimensions inside
//   often have `%2C` for commas. We fully URL-decode first so the matcher
//   sees real `|` and `,` characters regardless of how the URL came in.
//
// Case 2 — plain Amazon image URL (`…/I/<id>._AC_SL1500_.jpg`)
//   Strip the `._<modifiers>` suffix to land on the base image path with the
//   original extension preserved (jpg/jpeg/png/webp).
//
// Returns null when the URL doesn't look like an Amazon CDN path.
function extractAmazonDesignPng(url: string): string | null {
  if (!url) return null

  // Fully decode — handles `%7C`, `%2C`, `%2B`, and any other URL-encoded
  // chars that could otherwise split the separator pattern. Idempotent when
  // the URL is already decoded (literal `|`).
  let decoded = url
  try { decoded = decodeURIComponent(url) } catch { /* malformed escape — fall back to raw */ }

  // Case 1: composite URL with the design file between `|` markers.
  const composite = decoded.match(/_CLa\|[^|]*\|([^|]+?\.png)\|/i)
  if (composite) {
    return `https://m.media-amazon.com/images/I/${composite[1]}`
  }

  // Case 2: plain Amazon image with size/format modifiers — strip `._…` and
  // keep the base image path with its real extension.
  const base = decoded.match(/\/images\/I\/([^/._]+)\._[^/]*\.(jpg|jpeg|png|webp)(?:\?|$|#)/i)
  if (base) {
    return `https://m.media-amazon.com/images/I/${base[1]}.${base[2].toLowerCase()}`
  }

  return null
}

// Picks the right proxy for an image URL.
//
//   • `data:` URIs and already-proxied URLs (/api/proxy-image, weserv) are
//     returned unchanged — wrapping them again breaks them.
//   • Amazon CDN (m.media-amazon.com / images-amazon.com) uses composite URLs
//     like ".._CLa%7C…%7C..png" with pipe characters and gates hot-link
//     requests by referer/UA. weserv double-encodes the %7C and serves the
//     wrong variant — so we keep the local /api/proxy-image route for Amazon.
//   • Everything else routes through images.weserv.nl which fetches the image
//     from its own IPs (bypassing Cloudflare hotlink protection) and adds CORS
//     headers so canvas exports stay un-tainted.
function weservUrl(url: string): string {
  // data:image/...;base64,… → use directly, no proxy needed (and weserv would
  // simply fail to fetch it).
  if (/^data:image\//i.test(url)) return url
  // Already proxied — don't double-wrap.
  if (url.startsWith('/api/proxy-image?') || url.startsWith('https://images.weserv.nl/')) return url
  // Google / Bing thumbnail caches are public CDNs and can be loaded directly
  // by the browser for <img> display. No proxy in front means: shorter URLs
  // (no query-string mangling), no extra hop, no rate-limit risk on the proxy.
  // If something does fail, retryImageOnce() will swap to /api/proxy-image.
  if (/\b(?:encrypted-tbn\d?\.gstatic\.com|lh\d\.googleusercontent\.com|tse\d?\.mm\.bing\.net)\b/i.test(url)) {
    return url
  }
  // Amazon CDN composite URLs (the _CLa%7C…%7C pattern with pipe characters)
  // weserv mangles and serves the wrong variant — keep them on the local proxy.
  if (/(?:^|\/\/)(?:m\.media-amazon|images-(?:na\.)?ssl-images-amazon)\.com\//i.test(url)) {
    return `/api/proxy-image?url=${encodeURIComponent(url)}`
  }
  const stripped = url.replace(/^https?:\/\//i, '')
  return `https://images.weserv.nl/?url=${encodeURIComponent(stripped)}`
}

// Unwrap whichever proxy wrapper sits on top of an image URL, returning the
// underlying CDN URL. Used by the retry path so we can swap proxies after a
// weserv failure.
function unwrapProxy(url: string): string {
  const w = url.match(/^https?:\/\/images\.weserv\.nl\/\?url=(.+)$/)
  if (w) return `https://${decodeURIComponent(w[1])}`
  const p = url.match(/^\/api\/proxy-image\?url=(.+)$/)
  if (p) return decodeURIComponent(p[1])
  return url
}

// True when an image URL looks like a shirt mockup — the filename portion
// contains the word "shirt" and ends with an image extension. Covers the
// common conventions used by print-on-demand mockup CDNs:
//   • …/Mike-Vasil-…-shirt.webp     (schmidtstee.com etc.)
//   • …/shirt-blue.jpg              (leading "shirt")
//   • …/womens-shirt-mockup.png     ("shirt" embedded in filename)
// Unwraps any proxy wrapper first so we can inspect the real URL.
function imageUrlIsShirt(imageUrl: string | null | undefined): boolean {
  if (!imageUrl) return false
  const raw = unwrapProxy(imageUrl)
  // Strip query string / hash, then look at the filename (final path segment).
  const path = raw.split(/[?#]/)[0]
  const filename = path.substring(path.lastIndexOf('/') + 1)
  if (!/\.(webp|jpe?g|png|gif|avif)$/i.test(filename)) return false
  return /shirt/i.test(filename)
}

// Image-load retry: when the first src fails (weserv refused, hotlink-protected
// CDN, raw gstatic that's 404 / rate-limited, etc.), swap to the local
// /api/proxy-image route which can send a real browser UA. data-retry marks
// the element so a second failure goes silent instead of bouncing between
// the two proxies forever.
function retryImageOnce(img: HTMLImageElement, originalSrc: string): void {
  if (img.dataset.retry === '1') return
  img.dataset.retry = '1'
  const direct = unwrapProxy(originalSrc)
  if (!direct) return
  const next = `/api/proxy-image?url=${encodeURIComponent(direct)}`
  // Already on the local proxy — nothing better to fall back to.
  if (originalSrc.startsWith('/api/proxy-image?')) return
  if (next === originalSrc) return
  img.src = next
}

// Given a card's imageUrl (which is usually a weserv-proxied URL), unwrap to
// the underlying CDN URL and try the design
// PNG extraction. Works for items from the Amazon CSV upload AND for items
// that arrived through the scrape (since landingImage's data-old-hires is
// also a `_CLa…` composite). Returns null when no PNG is extractable.
function designPngFromImageUrl(imageUrl: string | null | undefined): string | null {
  if (!imageUrl) return null
  // Unwrap whichever proxy wrapper is on the URL — could be either the
  // legacy /api/proxy-image or the weserv CDN.
  const localProxy = imageUrl.match(/^\/api\/proxy-image\?url=(.+)$/)
  if (localProxy) return extractAmazonDesignPng(decodeURIComponent(localProxy[1]))
  const weserv = imageUrl.match(/^https?:\/\/images\.weserv\.nl\/\?url=(.+)$/)
  if (weserv) {
    // weserv stores the URL without protocol — restore it for the extractor.
    const stripped = decodeURIComponent(weserv[1])
    return extractAmazonDesignPng(`https://${stripped}`)
  }
  return extractAmazonDesignPng(imageUrl)
}

interface XMeta {
  creationTime: string
  likeCount: number | null
  viewCount: number | null
  externalUrl: string
}


// Parse a "12 hours ago" / "3 days ago" / "5 minutes ago" / "10 Days" string
// into hours. The trailing "ago" is optional so duration labels like the
// "niche-days-label" column from tierpod CSVs are handled the same way.
function parsePostedAgo(s: string): number | null {
  const m = s.trim().match(/^(\d+)\s+(second|minute|hour|day|week|month|year)s?(?:\s+ago)?$/i)
  if (!m) return null
  const n = parseInt(m[1], 10)
  const unit = m[2].toLowerCase()
  switch (unit) {
    case 'second': return n / 3600
    case 'minute': return n / 60
    case 'hour':   return n
    case 'day':    return n * 24
    case 'week':   return n * 24 * 7
    case 'month':  return n * 24 * 30
    case 'year':   return n * 24 * 365
  }
  return null
}

function titleFromUrl(url: string): string {
  try {
    const segs = new URL(url).pathname.split('/').filter(Boolean)
    const raw = segs.length >= 2 ? segs[1] : segs[0] ?? ''
    return raw.replace(/-/g, ' ')
  } catch { return url }
}

function googleImageUrl(title: string): string {
  return `https://www.google.com/search?q=${encodeURIComponent(title)}&tbm=isch&tbs=qdr:d`
}

function etsySearchUrl(title: string): string {
  const clean = title.replace(/\b(shirt|tee|hoodie|sweatshirt|t-shirt|tshirt)\b/gi, '').replace(/\s+/g, ' ').trim()
  return `https://www.etsy.com/search?q=${encodeURIComponent(clean + ' png')}&ref=search_bar`
}

function amazonSearchUrl(title: string): string {
  const clean = title.replace(/\s+/g, ' ').trim()
  return `https://www.amazon.com/s?k=${encodeURIComponent(clean + ' shirt')}`
}

function teepublicSearchUrl(title: string): string {
  const clean = title.replace(/\b(shirt|tee|hoodie|sweatshirt|t-shirt|tshirt)\b/gi, '').replace(/\s+/g, ' ').trim()
  return `https://www.teepublic.com/t-shirts?query=${encodeURIComponent(clean)}`
}

function compactNum(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K'
  return String(n)
}

function shortHost(url: string): string {
  try { return new URL(url).hostname.replace(/^www\./, '') }
  catch { return url }
}

interface TransformResult {
  id: string
  label: string
  beforeUrl: string
  afterUrl: string
  blob: Blob
  // Set after a successful upload to Canva — lets us verify the asset exists
  // and show which account/team it landed in.
  canvaAssetId?: string
}

// Mirrors lib/kie/client.ts KIE_MODELS — keep in sync.
const KIE_TRANSFORM_MODELS: { id: string; label: string; supportsImage: boolean; resolutions?: string[] }[] = [
  { id: 'nano-banana-pro',    label: 'Nano Banana Pro',     supportsImage: true,  resolutions: ['1K', '2K', '4K'] },
  { id: 'nano-banana-2',      label: 'Nano Banana 2',       supportsImage: true,  resolutions: ['1K', '2K', '4K'] },
  { id: 'nano-banana',        label: 'Nano Banana API',     supportsImage: true  },
  { id: 'gpt-image-2',        label: 'GPT Image 2',         supportsImage: true,  resolutions: ['1K', '2K', '4K'] },
  { id: '4o-image',           label: '4o Image API',        supportsImage: true  },
  { id: 'flux-2',             label: 'Flux 2',              supportsImage: true,  resolutions: ['1K', '2K'] },
  { id: 'flux-kontext',       label: 'Flux.1 Kontext API',  supportsImage: true  },
  { id: 'qwen-image-edit',    label: 'Qwen Image Edit',     supportsImage: true  },
  { id: 'ideogram-character', label: 'Ideogram Character',  supportsImage: true  },
  { id: 'grok-imagine',       label: 'Grok Imagine',        supportsImage: true  },
  { id: 'seedream-4-5',       label: 'Seedream 4.5',        supportsImage: false },
  { id: 'seedream-api',       label: 'Seedream API',        supportsImage: false },
  { id: 'imagen-4',           label: 'Imagen 4',            supportsImage: false },
  { id: 'ideogram-v3',        label: 'Ideogram V3',         supportsImage: false },
  { id: 'z-image',            label: 'Z-Image',             supportsImage: false },
]

const KIE_ASPECT_RATIOS = ['auto', '1:1', '4:3', '3:4', '16:9', '9:16', '3:2', '2:3'] as const

interface CropRect { x: number; y: number; w: number; h: number }

const CROP_KEY = 'etsycratch_crop'
function loadCropLS(): CropRect | null { try { return JSON.parse(localStorage.getItem(CROP_KEY) ?? 'null') } catch { return null } }
function saveCropLS(c: CropRect | null) { c ? localStorage.setItem(CROP_KEY, JSON.stringify(c)) : localStorage.removeItem(CROP_KEY) }

// ─── Helpers ─────────────────────────────────────────────────────────────────

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((res, rej) => {
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.onload = () => res(img)
    img.onerror = () => rej(new Error('Failed to load image'))
    img.src = src
  })
}

// Grid cards render images with object-cover inside a 3:4 box, and crop rects
// are stored as percentages of that box. This maps a crop back onto the
// image's natural pixels so the output matches what the card shows.
const GRID_CARD_ASPECT = 3 / 4

function cropToCanvas(img: HTMLImageElement, crop: CropRect | null): HTMLCanvasElement {
  const nw = img.naturalWidth
  const nh = img.naturalHeight
  const canvas = document.createElement('canvas')
  if (!crop) {
    canvas.width = nw
    canvas.height = nh
    canvas.getContext('2d')!.drawImage(img, 0, 0)
    return canvas
  }
  let visW = nw, visH = nh, offX = 0, offY = 0
  if (nw / nh > GRID_CARD_ASPECT) { visW = nh * GRID_CARD_ASPECT; offX = (nw - visW) / 2 }
  else { visH = nw / GRID_CARD_ASPECT; offY = (nh - visH) / 2 }
  const sx = Math.min(nw - 1, Math.max(0, Math.round(offX + (crop.x / 100) * visW)))
  const sy = Math.min(nh - 1, Math.max(0, Math.round(offY + (crop.y / 100) * visH)))
  const sw = Math.max(1, Math.min(nw - sx, Math.round((crop.w / 100) * visW)))
  const sh = Math.max(1, Math.min(nh - sy, Math.round((crop.h / 100) * visH)))
  canvas.width = sw
  canvas.height = sh
  canvas.getContext('2d')!.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh)
  return canvas
}

// Fetch an image as a blob (keeps the canvas untainted). Falls back to the
// local proxy when the first source refuses the request.
async function fetchImageBlob(src: string): Promise<Blob> {
  try {
    const r = await fetch(src)
    if (!r.ok) throw new Error(`Fetch ${r.status}`)
    return await r.blob()
  } catch (err) {
    if (src.startsWith('/api/proxy-image?') || /^(data|blob):/i.test(src)) throw err
    const r = await fetch(`/api/proxy-image?url=${encodeURIComponent(unwrapProxy(src))}`)
    if (!r.ok) throw new Error(`Fetch ${r.status}`)
    return await r.blob()
  }
}

async function croppedPngBlob(src: string, crop: CropRect | null): Promise<Blob> {
  const objUrl = URL.createObjectURL(await fetchImageBlob(src))
  try {
    const canvas = cropToCanvas(await loadImg(objUrl), crop)
    return await new Promise<Blob>((res, rej) =>
      canvas.toBlob(b => b ? res(b) : rej(new Error('Could not read image pixels')), 'image/png'))
  } finally {
    URL.revokeObjectURL(objUrl)
  }
}

// ─── Step indicator ──────────────────────────────────────────────────────────

const STEPS: { key: string; label: string; icon: string; alwaysUnlocked?: boolean; externalRoute?: string; colorTheme?: 'teal' | 'orange' }[] = [
  { key: 'upload',    label: 'Upload',    icon: 'M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12' },
  { key: 'grid',      label: 'Scrape',    icon: 'M4 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2V6zM14 6a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2V6zM4 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2H6a2 2 0 01-2-2v-2zM14 16a2 2 0 012-2h2a2 2 0 012 2v2a2 2 0 01-2 2h-2a2 2 0 01-2-2v-2z' },
  { key: 'transform', label: 'Transform', icon: 'M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z' },
  { key: 'results',   label: 'Results',   icon: 'M19 11H5m14-4H5m14 8H5m14 4H5' },
  // Studio is no longer a top-level step; users reach it via "Open in Studio" on
  // the results screen. Keeping the studio render branch intact below so
  // existing navigation still works.
  { key: 'mockups',   label: 'Mockups',   icon: 'M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z', alwaysUnlocked: true, colorTheme: 'teal' },
  { key: 'seo',       label: 'SEO & Listing', icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z', alwaysUnlocked: true, colorTheme: 'teal' },
  { key: 'etsy',      label: 'Etsy',      icon: 'M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z', alwaysUnlocked: true, colorTheme: 'orange', externalRoute: '/projects/etsy-listing/etsy' },
]

function StepBar({ current, onStep, unlocked }: { current: Step; onStep: (s: Step) => void; unlocked: Set<Step> }) {
  const router = useRouter()
  const idx = STEPS.findIndex(s => s.key === current)
  const scrollRef = useRef<HTMLDivElement>(null)

  // Convert vertical mouse-wheel input into horizontal scroll on the step bar
  // so the user can flick through steps without holding Shift. Attached as a
  // non-passive listener so preventDefault() actually suppresses the page scroll.
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const onWheel = (e: WheelEvent) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return
      // Only intercept when there's actually somewhere to scroll horizontally.
      if (el.scrollWidth <= el.clientWidth) return
      e.preventDefault()
      el.scrollLeft += e.deltaY
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  // Keep the active step in view when it changes (e.g. clicking Continue).
  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const btn = el.querySelector<HTMLButtonElement>(`[data-step="${current}"]`)
    btn?.scrollIntoView({ behavior: 'smooth', block: 'nearest', inline: 'center' })
  }, [current])

  return (
    <div ref={scrollRef} className="flex items-center gap-1 px-5 py-3 bg-[#131315] border-b border-[#2a2a2a] overflow-x-auto scrollbar-thin">
      {STEPS.map((s, i) => {
        const active    = s.key === current
        // All steps are freely navigable — the previous gated-flow lock was
        // dropped so the user can preview every page without uploading first.
        const canClick  = true
        const done      = unlocked.has(s.key as Step) && i < idx && !s.alwaysUnlocked
        const isSpecial = !!s.alwaysUnlocked
        const isOrange  = s.colorTheme === 'orange'
        return (
          <div key={s.key} className="flex items-center gap-1">
            {i > 0 && (
              <div className={`mx-1 ${isSpecial ? 'w-6 h-px border-t border-dashed border-[#444]' : `w-8 h-px ${i <= idx ? 'bg-purple-500' : 'bg-[#333]'}`}`} />
            )}
            <button
              data-step={s.key}
              onClick={() => {
                if (s.externalRoute) router.push(s.externalRoute)
                else if (canClick) onStep(s.key as Step)
              }}
              disabled={!canClick}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-xs font-medium transition-all ${
                active && isOrange
                  ? 'bg-orange-600 text-white'
                  : active && isSpecial
                  ? 'bg-teal-600 text-white'
                  : active
                  ? 'bg-purple-600 text-white'
                  : done
                  ? 'bg-purple-600/20 text-purple-400 hover:bg-purple-600/30'
                  : isOrange
                  ? 'text-orange-400 hover:text-orange-300 hover:bg-orange-500/10 border border-orange-500/30'
                  : isSpecial
                  ? 'text-teal-400 hover:text-teal-300 hover:bg-teal-500/10 border border-teal-500/20'
                  : canClick
                  ? 'text-gray-400 hover:text-white hover:bg-[#1e1e20]'
                  : 'text-gray-600 cursor-not-allowed'
              }`}
            >
              {isOrange ? (
                <span className="font-black text-sm leading-none">E</span>
              ) : (
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={s.icon} />
                </svg>
              )}
              {s.label}
            </button>
          </div>
        )
      })}
    </div>
  )
}

// ═════════════════════════════════════════════════════════════════════════════
//  MAIN PAGE
// ═════════════════════════════════════════════════════════════════════════════

export default function ProjectsPage() {
  const router = useRouter()

  // ── Global state ────────────────────────────────────────────────────────────
  const [step, setStep] = useState<Step>('upload')
  const [unlocked, setUnlocked] = useState<Set<Step>>(new Set(['upload', 'mockups', 'seo']))
  const [fileName, setFileName] = useState('')

  // ── Step 1: Upload ──────────────────────────────────────────────────────────
  const [uploadLoading, setUploadLoading] = useState(false)

  // ── Step 2: Grid ────────────────────────────────────────────────────────────
  const [gridItems, setGridItems] = useState<GridItem[]>([])
  const [gridSelected, setGridSelected] = useState<Set<string>>(new Set())
  const [scraping, setScraping] = useState(false)
  const [scrapeProgress, setScrapeProgress] = useState({ done: 0, total: 0 })
  const scrapeStarted = useRef(false)
  const abortRef = useRef(false)
  const [gridFilter, setGridFilter] = useState<'all'|'loaded'|'loading'|'failed'>('all')
  const [crop, setCrop] = useState<CropRect | null>(null)
  const [cropMode, setCropMode] = useState(false)
  // Per-design crop overrides (item id → rect) for designs the shared crop
  // doesn't fit. cropTargetId is the single card being recropped, if any.
  const [itemCrops, setItemCrops] = useState<Record<string, CropRect>>({})
  const [cropTargetId, setCropTargetId] = useState<string | null>(null)
  const cropDragRef = useRef<{ startX: number; startY: number; currentX: number; currentY: number; active: boolean; el: HTMLDivElement | null }>({ startX: 0, startY: 0, currentX: 0, currentY: 0, active: false, el: null })
  const [liveCrop, setLiveCrop] = useState<CropRect | null>(null)
  const [showDupes, setShowDupes] = useState(false)
  const [dupes, setDupes] = useState<{ title: string; count: number }[]>([])
  const [showCropOnly, setShowCropOnly] = useState(false)
  const [keyword, setKeyword] = useState('')
  const [keywordFilter, setKeywordFilter] = useState(false)
  const [hideDuplicates, setHideDuplicates] = useState(false)
  // When true, the grid only shows the items currently ticked in gridSelected.
  const [showSelectedOnly, setShowSelectedOnly] = useState(false)
  // When true, hide every item that doesn't have a transparent design PNG
  // extracted from its Amazon composite URL.
  const [pngOnly, setPngOnly] = useState(false)
  // "Shirt Only" filter: keeps items whose image URL ends with `-shirt.<ext>`,
  // matching the convention used by many print-on-demand mockup CDNs
  // (e.g. images.schmidtstee.com/…/Mike-Vasil-…-shirt.webp).
  const [shirtOnly, setShirtOnly] = useState(false)
  // Posted-time filter (in hours). null = no filter / show all.
  const [postedWithinHours, setPostedWithinHours] = useState<number | null>(null)
  // Amazon metadata filters (JSON import). null = inactive.
  const [maxBsr, setMaxBsr] = useState<number | null>(null)        // hide items with BSR > maxBsr
  const [minScore, setMinScore] = useState<number | null>(null)    // hide items with score < minScore
  const [maxPrice, setMaxPrice] = useState<number | null>(null)    // hide items with price > maxPrice
  const [brandFilter, setBrandFilter] = useState<string>('')       // case-insensitive contains match
  // Posted-time sort direction. 'newest' first by default when the CSV has time data.
  const [postedSort, setPostedSort] = useState<'newest' | 'oldest'>('newest')
  const [aiExplain, setAiExplain] = useState<{ id: string; title: string; text: string; loading: boolean } | null>(null)

  // ── Step 1c: Paste URLs directly (alternative to Excel upload) ──────────────
  const [pasteUrls, setPasteUrls] = useState('')
  const [pasteLoading, setPasteLoading] = useState(false)

  const handleExtractUrls = async () => {
    const text = pasteUrls.trim()
    if (!text) { toast.error('Paste at least one URL'); return }
    setPasteLoading(true)
    try {
      type Parsed = {
        url: string
        title?: string | null
        imageUrl: string | null
        postedAgo: string | null
        postedAgoHours: number | null
      }
      const parsed: Parsed[] = []

      const XLSX = await import('xlsx')
      const workbook = XLSX.read(text, { type: 'string', raw: true })
      const rows = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1 })
      for (const row of rows) {
        const cells = row.filter((cell): cell is string => typeof cell === 'string')
        let rowUrl: string | null = null
        let rowImg: string | null = null
        let rowTime: string | null = null
        let rowHours: number | null = null
        for (const cell of cells) {
          const s = cell.trim()
          if (!s) continue
          if (!rowImg) {
            const img = pullImageFromCell(s)
            if (img) { rowImg = img; continue }
          }
          if (!rowTime) {
            const h = parsePostedAgo(s)
            if (h != null) { rowTime = s; rowHours = h; continue }
          }
          if (!rowUrl && isProductPageUrl(s)) rowUrl = s
        }
        if (!rowUrl) continue
        parsed.push({ url: rowUrl, title: titleFromImportRow(row, rows[0]), imageUrl: rowImg, postedAgo: rowTime, postedAgoHours: rowHours })
      }

      // If row-based parsing found nothing (e.g. a paragraph with URLs
      // scattered through prose), fall back to greedy URL extraction.
      if (!parsed.length) {
        const matches = text.match(/https?:\/\/[^\s"'<>]+/gi) ?? []
        for (const url of matches) {
          if (isProductPageUrl(url)) {
            parsed.push({ url, imageUrl: null, postedAgo: null, postedAgoHours: null })
          }
        }
      }

      if (!parsed.length) { toast.error('No URLs found in the pasted text'); setPasteLoading(false); return }

      // Backfill embedded image URLs across rows that share the same URL —
      // same logic as the file-upload path.
      const imageByUrl = new Map<string, string>()
      for (const p of parsed) {
        if (p.imageUrl && !imageByUrl.has(p.url)) imageByUrl.set(p.url, p.imageUrl)
      }
      let backfilled = 0
      for (const p of parsed) {
        if (!p.imageUrl) {
          const shared = imageByUrl.get(p.url)
          if (shared) { p.imageUrl = shared; backfilled++ }
        }
      }

      setFileName(`Pasted (${parsed.length})`)
      setGridItems(parsed.map((p, i) => ({
        id: `paste-${Date.now()}-${i}`,
        url: p.url,
        imageUrl: p.imageUrl ? weservUrl(p.imageUrl) : null,
        status: p.imageUrl ? 'done' : 'pending',
        error: null,
        title: p.title ?? titleFromUrl(p.url),
        postedAgo: p.postedAgo,
        postedAgoHours: p.postedAgoHours,
      })))
      unlock('grid')
      setStep('grid')
      scrapeStarted.current = false
      setPasteUrls('')

      const withImage = parsed.filter(p => p.imageUrl).length
      const needScrape = parsed.length - withImage
      const parts = [`Added ${parsed.length} URLs`, `${withImage} with image`]
      if (backfilled > 0) parts.push(`${backfilled} backfilled`)
      if (needScrape > 0) parts.push(`${needScrape} need scrape`)
      toast.success(parts.join(' · '))
    } finally {
      setPasteLoading(false)
    }
  }

  // ── Step 3: Transform ───────────────────────────────────────────────────────
  const [transformImages, setTransformImages] = useState<{ id: string; label: string; url: string }[]>([])
  const [transformSelected, setTransformSelected] = useState<Set<string>>(new Set())
  const [prompt, setPrompt] = useState('')
  const [transformModel, setTransformModel] = useState<string>('nano-banana-pro')
  const [transformAspectRatio, setTransformAspectRatio] = useState<string>('auto')
  const [transformResolution, setTransformResolution] = useState<string>('1K')
  const [transformTransparent, setTransformTransparent] = useState<boolean>(true)
  const [transforming, setTransforming] = useState(false)
  const [transformProgress, setTransformProgress] = useState({ done: 0, total: 0, current: '' })

  // ── Step 4: Results / Studio ─────────────────────────────────────────────────
  const [results, setResults] = useState<TransformResult[]>([])
  const [compareId, setCompareId] = useState<string | null>(null)
  const [studioSelectedId, setStudioSelectedId] = useState<string | null>(null)
  const studioAsset = results.find(r => r.id === studioSelectedId) ?? null

  // ── Load saved crop ────────────────────────────────────────────────────────
  useEffect(() => { const c = loadCropLS(); if (c) setCrop(c) }, [])

  // ── Unlock helper ───────────────────────────────────────────────────────────
  const unlock = (s: Step) => setUnlocked(prev => new Set([...prev, s]))

  // ═══════════════════════════════════════════════════════════════════════════
  //  STEP 1: FILE UPLOAD
  // ═══════════════════════════════════════════════════════════════════════════

  const onDrop = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return

    // Check if it's a direct PNG upload
    if (file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')) {
      const url = URL.createObjectURL(file)
      setFileName(file.name)
      setGridItems([{
        id: 'png-0',
        url: file.name,
        imageUrl: url,
        status: 'done',
        error: null,
        title: file.name.replace(/\.png$/i, '').replace(/-/g, ' '),
      }])
      setGridSelected(new Set(['png-0']))
      unlock('grid')
      unlock('transform')
      // Skip grid step — go straight to setting up transform images
      setTransformImages([{ id: 'png-0', label: file.name.replace('.png', ''), url }])
      setTransformSelected(new Set(['png-0']))
      setStep('grid')
      toast.success('PNG loaded!')
      return
    }

    // Excel/CSV parsing
    setUploadLoading(true)
    try {
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })

      // Helpers hoisted to module scope (pullImageFromCell, isProductPageUrl)
      // — see definitions near the top of the file.

      // Every row with a URL gets its own card — no upload-time dedup. The
      // "Hide Duplicates" toggle in the toolbar handles filtering after.
      type Parsed = {
        url: string
        title?: string | null
        imageUrl: string | null
        postedAgo: string | null
        postedAgoHours: number | null
      }
      const parsed: Parsed[] = []
      for (const sn of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sn], { header: 1 }) as unknown[][]
        for (const row of rows) {
          let rowUrl: string | null = null
          let rowImg: string | null = null
          let rowTime: string | null = null
          let rowHours: number | null = null
          for (const cell of row) {
            if (typeof cell !== 'string') continue
            const s = cell.trim()
            if (!s) continue
            // 1) Image URL — direct, /imgres, data:, gstatic thumbnail, etc.
            //    Picked first so we never confuse the image URL with the
            //    product URL (the two often sit in adjacent columns).
            if (!rowImg) {
              const img = pullImageFromCell(s)
              if (img) { rowImg = img; continue }
            }
            // 2) Posted time ("12 hours ago" / "an hour ago").
            if (!rowTime) {
              const h = parsePostedAgo(s)
              if (h != null) { rowTime = s; rowHours = h; continue }
            }
            // 3) First plain http(s) URL that *looks like* a product page is
            //    the product link. Skips image hosts so we don't store
            //    `gstatic.com/...` as the product URL.
            if (!rowUrl && isProductPageUrl(s)) rowUrl = s
          }
          if (!rowUrl) continue
          parsed.push({ url: rowUrl, title: titleFromImportRow(row, rows[0]), imageUrl: rowImg, postedAgo: rowTime, postedAgoHours: rowHours })
        }
      }
      if (!parsed.length) {
        toast.error('No product links found in this file', {
          description: 'CSV / Excel imports need a column containing full https:// product links. Export the product link (href) field from Google Shopping, then upload again, or paste product links above. Names and prices alone cannot be imported.',
          duration: 12000,
        })
        setUploadLoading(false)
        return
      }

      // Propagate embedded image URLs across rows that share the same product
      // URL. If row 1 has the Knicks-hat URL + image, but rows 17, 42 only
      // have the URL, all three should inherit row 1's image instead of
      // hitting /api/scrape (and almost certainly getting Cloudflare-blocked).
      const imageByUrl = new Map<string, string>()
      for (const p of parsed) {
        if (p.imageUrl && !imageByUrl.has(p.url)) imageByUrl.set(p.url, p.imageUrl)
      }
      let backfilled = 0
      for (const p of parsed) {
        if (!p.imageUrl) {
          const shared = imageByUrl.get(p.url)
          if (shared) { p.imageUrl = shared; backfilled++ }
        }
      }

      setFileName(file.name)
      // Rows that ship an image URL are marked 'done' on the spot — the
      // scrape worker skips items that aren't in 'pending' state.
      setGridItems(parsed.map((p, i) => ({
        id: `item-${i}`,
        url: p.url,
        imageUrl: p.imageUrl ? weservUrl(p.imageUrl) : null,
        status: p.imageUrl ? 'done' : 'pending',
        error: null,
        title: p.title ?? titleFromUrl(p.url),
        postedAgo: p.postedAgo,
        postedAgoHours: p.postedAgoHours,
      })))
      unlock('grid')
      setStep('grid')
      scrapeStarted.current = false
      const withImage = parsed.filter(p => p.imageUrl).length
      const needScrape = parsed.length - withImage
      const parts = [`Found ${parsed.length} URLs`, `${withImage} with image`]
      if (backfilled > 0) parts.push(`${backfilled} backfilled from duplicates`)
      if (needScrape > 0) parts.push(`${needScrape} need scrape`)
      toast.success(parts.join(' · '))
    } catch {
      toast.error('Failed to parse file')
    }
    setUploadLoading(false)
  }, [])

  const { getRootProps, getInputProps, isDragActive } = useDropzone({
    onDrop,
    accept: {
      'text/csv': ['.csv'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
      'application/vnd.ms-excel': ['.xls'],
      'image/png': ['.png'],
    },
    maxFiles: 1,
    disabled: uploadLoading,
  })

  // ── Step 1b': Amazon product list upload ────────────────────────────────────
  const [amazonLoading, setAmazonLoading] = useState(false)

  const onDropAmazon = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setAmazonLoading(true)
    try {
      type Parsed = {
        url: string
        title: string
        imageUrl: string | null
        designPngUrl: string | null
        postedAgo: string | null
        postedAgoHours: number | null
        amzMeta?: GridItem['amzMeta']
      }
      const parsed: Parsed[] = []
      // Dedupe by ASIN instead of full URL — `amazon.com/dp/B0H` and
      // `amazon.com/Product/dp/B0H` refer to the same product.
      const seenAsins = new Set<string>()

      // JSON shortcut: when the file is a JSON array of product objects (the
      // shape produced by tools like LinkMyNiche), every row already has
      // explicit `ahref`, `img`, `title` etc. — skip the row-by-row cell
      // scanning entirely.
      if (file.name.toLowerCase().endsWith('.json') || file.type === 'application/json') {
        try {
          const text = await file.text()
          const data: unknown = JSON.parse(text)
          if (!Array.isArray(data)) throw new Error('JSON root must be an array')
          // Parse a string like "$16.99" or "16.99" into a number for filtering;
          // returns null if it doesn't look like a price.
          const parsePriceNum = (v: unknown): number | null => {
            if (typeof v === 'number') return v
            if (typeof v !== 'string') return null
            const m = v.replace(/[^0-9.]/g, '')
            return m ? parseFloat(m) : null
          }
          const parseIntField = (v: unknown): number | null => {
            if (typeof v === 'number') return Number.isFinite(v) ? v : null
            if (typeof v !== 'string') return null
            const m = v.replace(/[^0-9]/g, '')
            return m ? parseInt(m, 10) : null
          }
          const parseFloatField = (v: unknown): number | null => {
            if (typeof v === 'number') return Number.isFinite(v) ? v : null
            if (typeof v !== 'string') return null
            const m = v.replace(/[^0-9.]/g, '')
            return m ? parseFloat(m) : null
          }
          for (const raw of data) {
            const row = raw as {
              ahref?: string; url?: string; asin?: string;
              img?: string; image?: string;
              title?: string; name?: string;
              date?: string;
              price?: string; bsr?: string | number;
              brand?: string; score?: string | number;
              reviews?: string | number; ratings?: string | number;
              badge?: string;
            }
            const amazonUrl = row.ahref || row.url
              || (row.asin ? `https://www.amazon.com/dp/${row.asin}` : undefined)
            if (!amazonUrl || !isAmazonProductUrl(amazonUrl)) continue
            const asin = extractAsin(amazonUrl)!
            if (seenAsins.has(asin)) continue
            seenAsins.add(asin)
            const imageUrl = row.img || row.image || null
            const title = (row.title || row.name || titleFromUrl(amazonUrl))
              .replace(/\s*\.{3,}\s*$/, '').trim()
            const badge = (typeof row.badge === 'string' && row.badge.toLowerCase() !== 'n/a')
              ? row.badge : null
            const amzMeta: GridItem['amzMeta'] = {
              asin,
              price: row.price && parsePriceNum(row.price) != null ? row.price : null,
              bsr: parseIntField(row.bsr),
              brand: typeof row.brand === 'string' ? row.brand : null,
              score: parseFloatField(row.score),
              reviews: parseIntField(row.reviews),
              ratings: parseFloatField(row.ratings),
              badge,
              // Strip Amazon's noisy "Date First Available\n…" prefix that the
              // LinkMyNiche export sometimes ships with.
              date: typeof row.date === 'string'
                ? row.date.replace(/^Date First Available[\s\n:]*/i, '').trim()
                : null,
            }
            parsed.push({
              url: amazonUrl,
              title,
              imageUrl,
              designPngUrl: imageUrl ? extractAmazonDesignPng(imageUrl) : null,
              postedAgo: null,
              postedAgoHours: null,
              amzMeta,
            })
          }
          if (!parsed.length) { toast.error('No Amazon products found in JSON'); setAmazonLoading(false); return }
          setFileName(file.name)
          setGridItems(parsed.map((p, i) => ({
            id: `amz-${i}`,
            url: p.url,
            imageUrl: p.imageUrl ? weservUrl(p.imageUrl) : null,
            status: p.imageUrl ? 'done' : 'pending',
            error: null,
            title: p.title,
            designPngUrl: p.designPngUrl,
            postedAgo: p.postedAgo,
            postedAgoHours: p.postedAgoHours,
            amzMeta: p.amzMeta,
          })))
          unlock('grid')
          setStep('grid')
          scrapeStarted.current = false
          const withImage = parsed.filter(p => p.imageUrl).length
          const withPng = parsed.filter(p => p.designPngUrl).length
          toast.success(`Found ${parsed.length} Amazon products — ${withImage} with image, ${withPng} with design PNG`)
          setAmazonLoading(false)
          return
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Failed to parse JSON'
          toast.error(msg)
          setAmazonLoading(false)
          return
        }
      }

      // CSV / XLSX path — original cell-scanning parser.
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })

      // Junk strings that show up as cells in tierpod-style exports — we never
      // want any of these to be picked as a product title.
      const isJunkCell = (s: string): boolean => {
        const lower = s.toLowerCase()
        if (parsePostedAgo(s) != null) return true              // "10 Days"
        if (/^bsr\s*:/i.test(s)) return true                    // "BSR: 836,374"
        if (/^\$\d+(\.\d+)?$/.test(s)) return true              // "$13.99"
        if (/^[+-]?\d+(\.\d+)?%$/.test(s)) return true          // "-27%"
        if (/^[A-Z][a-z]+\s+\d+,\s*\d{4}$/.test(s)) return true // "May 13, 2026"
        if (/^history\b/i.test(s)) return true                  // "History (  )"
        if (lower === 'n/a' || lower === 'no data') return true
        if (['hot', 'trending', 'declining', 'stable', 'cold'].includes(lower)) return true
        return false
      }

      // Pull a real image URL out of a Google /imgres redirect cell — the
      // original Amazon CDN URL is in the imgurl= param.
      const extractImgres = (s: string): string | null => {
        try {
          const u = new URL(s)
          if (!u.hostname.includes('google.')) return null
          const imgurl = u.searchParams.get('imgurl')
          return imgurl ? decodeURIComponent(imgurl) : null
        } catch { return null }
      }

      for (const sn of wb.SheetNames) {
        const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[sn], { header: 1 }) as unknown[][]
        for (const row of rows) {
          let amazonUrl: string | null = null
          let imgresImage: string | null = null
          let amazonImage: string | null = null
          let postedAgo: string | null = null
          const titleCandidates: string[] = []

          for (const cell of row) {
            if (typeof cell !== 'string') continue
            const s = cell.trim()
            if (!s) continue
            // 1) Amazon product URL (/dp/ pattern).
            // Any URL on amazon.* that carries a 10-char ASIN qualifies as the
            // product link — handles /dp/, /gp/product/, /gp/aw/d/, with or
            // without an SEO slug prefix.
            if (!amazonUrl && isAmazonProductUrl(s)) {
              amazonUrl = s
              continue
            }
            // 2) Google imgres URL — keep only when it carries a `_CLa…` composite.
            if (!imgresImage && /^https?:\/\/(?:www\.)?google\.[a-z.]+\/imgres\?/i.test(s)) {
              const candidate = extractImgres(s)
              if (candidate && /_CLa(?:%7C|\|)/i.test(candidate)) imgresImage = candidate
              continue
            }
            // 3) Direct Amazon CDN image — only the `_CLa…` composites
            // (the t-shirt mockups), never the standalone promo banners.
            if (!amazonImage
                && /^https?:\/\/(?:m\.|images-na\.ssl-)?(?:media-)?amazon\.com\/images\/I\//i.test(s)
                && /_CLa(?:%7C|\|)/i.test(s)) {
              amazonImage = s
              continue
            }
            // 4) "10 Days" / "12 hours ago" / etc. — store as postedAgo for
            // the time filter/sort UI.
            if (!postedAgo && parsePostedAgo(s) != null) {
              postedAgo = s
              continue
            }
            // 5) Anything else that isn't a URL or a known junk label is a
            // title candidate. The longest one wins — titles are usually the
            // longest text on the row.
            if (/^https?:\/\//i.test(s)) continue
            if (s.toLowerCase() === 'amazon.com' || s.toLowerCase() === 'related searches') continue
            if (isJunkCell(s)) continue
            titleCandidates.push(s.replace(/\s*\.{3,}\s*$/, '').trim())
          }

          if (!amazonUrl) continue
          const asin = extractAsin(amazonUrl)!
          if (seenAsins.has(asin)) continue
          seenAsins.add(asin)
          // Longest candidate is almost always the real product title.
          const title = titleCandidates.length
            ? titleCandidates.reduce((a, b) => (a.length >= b.length ? a : b))
            : null
          const postedAgoHours = postedAgo ? parsePostedAgo(postedAgo) : null
          // Only Amazon CDN URLs are kept. The composite URL is the reliable
          // display — it renders the t-shirt mockup with the design on it. The
          // extracted design PNG is kept as metadata for the "Open image" button
          // and the PNG-only filter, but is NOT used as the card thumbnail
          // because stripping `_CLa…` falls back to the Amazon Fresh banner for
          // many products (only standalone designs render as a bare PNG).
          const compositeImageUrl = imgresImage ?? amazonImage
          const designPngUrl =
            extractAmazonDesignPng(imgresImage ?? '') ??
            extractAmazonDesignPng(amazonImage ?? '')
          parsed.push({
            url: amazonUrl,
            title: title ?? titleFromUrl(amazonUrl),
            imageUrl: compositeImageUrl,
            designPngUrl,
            postedAgo,
            postedAgoHours,
          })
        }
      }

      if (!parsed.length) {
        toast.error('No Amazon products found in file')
        setAmazonLoading(false)
        return
      }

      setFileName(file.name)
      // Items with an embedded image URL skip the scrape step entirely — they
      // arrive in 'done' state with the image already populated.
      setGridItems(parsed.map((p, i) => ({
        id: `amz-${i}`,
        url: p.url,
        imageUrl: p.imageUrl ? weservUrl(p.imageUrl) : null,
        status: p.imageUrl ? 'done' : 'pending',
        error: null,
        title: p.title,
        designPngUrl: p.designPngUrl,
        postedAgo: p.postedAgo,
        postedAgoHours: p.postedAgoHours,
      })))
      unlock('grid')
      setStep('grid')
      scrapeStarted.current = false
      const withImage = parsed.filter(p => p.imageUrl).length
      const withPng = parsed.filter(p => p.designPngUrl).length
      toast.success(`Found ${parsed.length} Amazon products — ${withImage} with image, ${withPng} with design PNG`)
    } catch {
      toast.error('Failed to parse Amazon file')
    }
    setAmazonLoading(false)
  }, [])

  const amazonDropzone = useDropzone({
    onDrop: onDropAmazon,
    accept: {
      'text/csv': ['.csv'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
      'application/vnd.ms-excel': ['.xls'],
      'application/json': ['.json'],
    },
    maxFiles: 1,
    disabled: amazonLoading,
  })

  // ── Step 1b: Twitter/X Excel upload ─────────────────────────────────────────

  const [xLoading, setXLoading] = useState(false)

  const onDropX = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return

    setXLoading(true)
    try {
      const XLSX = await import('xlsx')
      const wb = XLSX.read(await file.arrayBuffer(), { type: 'array' })
      const rows: Record<string, unknown>[] = []
      for (const sn of wb.SheetNames) {
        const sheetRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[sn], { defval: '' })
        rows.push(...sheetRows)
      }

      // Be permissive about column names — match case-insensitively, allow alternates.
      const pickField = (row: Record<string, unknown>, ...candidates: string[]): string => {
        const keys = Object.keys(row)
        for (const c of candidates) {
          const k = keys.find(x => x.toLowerCase().trim() === c.toLowerCase())
          if (k && row[k] != null) {
            const v = row[k]
            return typeof v === 'string' ? v.trim() : String(v).trim()
          }
        }
        return ''
      }

      const items: GridItem[] = []
      rows.forEach((row, i) => {
        const tweetUrl = pickField(row, 'Tweet URL', 'tweet_url', 'tweet')
        if (!tweetUrl || !/^https?:\/\//i.test(tweetUrl)) return

        const externalUrl = pickField(row, 'External URLs', 'External URL', 'external_url')
        const creationTime = pickField(row, 'Creation Time', 'created_at', 'date')
        const likeRaw = pickField(row, 'Like Count', 'likes', 'favorite_count')
        const viewRaw = pickField(row, 'View Count', 'views', 'view_count')
        const likeCount = likeRaw ? Number(likeRaw.replace(/[^\d.-]/g, '')) : null
        const viewCount = viewRaw ? Number(viewRaw.replace(/[^\d.-]/g, '')) : null

        items.push({
          id: `xitem-${i}`,
          url: tweetUrl,
          imageUrl: null,
          status: 'pending',
          error: null,
          title: creationTime || tweetUrl,
          xMeta: {
            creationTime,
            likeCount: likeCount != null && !Number.isNaN(likeCount) ? likeCount : null,
            viewCount: viewCount != null && !Number.isNaN(viewCount) ? viewCount : null,
            externalUrl,
          },
        })
      })

      if (!items.length) {
        toast.error('No tweet URLs found in file')
        setXLoading(false)
        return
      }

      setFileName(file.name)
      setGridItems(items)
      unlock('grid')
      setStep('grid')
      scrapeStarted.current = false
      toast.success(`Found ${items.length} tweets`)
    } catch {
      toast.error('Failed to parse Twitter/X file')
    }
    setXLoading(false)
  }, [])

  const xDropzone = useDropzone({
    onDrop: onDropX,
    accept: {
      'text/csv': ['.csv'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'],
      'application/vnd.ms-excel': ['.xls'],
    },
    maxFiles: 1,
    disabled: xLoading,
  })

  // ═══════════════════════════════════════════════════════════════════════════
  //  STEP 2: SCRAPE
  // ═══════════════════════════════════════════════════════════════════════════

  const scrapeAll = useCallback(async () => {
    setScraping(true)
    abortRef.current = false
    setScrapeProgress({ done: 0, total: gridItems.length })

    let doneCount = gridItems.filter(i => i.status === 'done').length
    const queue = gridItems.filter(i => i.status === 'pending')
    // 12 parallel scrapes — Cloudflare-blocked sites fail-fast on 403/503
    // and successful scrapes are I/O-bound, so higher concurrency is safe.
    const CONCURRENCY = 12

    // URL → in-flight Promise cache. When the file has duplicate URLs (e.g.
    // 57 rows pointing at 17 unique pages), every row beyond the first reuses
    // the same fetch result instead of re-scraping. Cuts both wall time and
    // server load proportional to the duplicate ratio.
    type ScrapeOutcome =
      | { ok: true; imageUrl: string | null }
      | { ok: false; error: string }
    const scrapeCache = new Map<string, Promise<ScrapeOutcome>>()

    const fetchOnce = (url: string, isXMeta: boolean): Promise<ScrapeOutcome> => {
      const cached = scrapeCache.get(url)
      if (cached) return cached
      const p: Promise<ScrapeOutcome> = (async () => {
        try {
          const apiUrl = isXMeta ? '/api/twitter-preview' : '/api/scrape'
          const res = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url }),
          })
          if (!res.ok) {
            const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }))
            return { ok: false, error: data.error || `HTTP ${res.status}` }
          }
          const data = await res.json()
          return { ok: true, imageUrl: data.imageUrl ?? null }
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : 'Failed' }
        }
      })()
      scrapeCache.set(url, p)
      return p
    }

    const worker = async () => {
      while (queue.length > 0) {
        if (abortRef.current) return
        const item = queue.shift()!

        setGridItems(prev => prev.map(p =>
          p.id === item.id ? { ...p, status: 'scraping' } : p
        ))

        const outcome = await fetchOnce(item.url, !!item.xMeta)

        if (!outcome.ok) {
          setGridItems(prev => prev.map(p =>
            p.id === item.id ? { ...p, status: 'failed', error: outcome.error } : p
          ))
        } else if (!outcome.imageUrl && !item.xMeta) {
          // X tweets are allowed to come back with no preview — render a
          // placeholder rather than mark them as failed. Google scrapes
          // still require an image to be useful.
          setGridItems(prev => prev.map(p =>
            p.id === item.id ? { ...p, status: 'failed', error: 'No preview image' } : p
          ))
        } else {
          const proxyUrl = outcome.imageUrl ? weservUrl(outcome.imageUrl) : null
          setGridItems(prev => prev.map(p =>
            p.id === item.id ? { ...p, status: 'done', imageUrl: proxyUrl } : p
          ))
        }

        doneCount++
        setScrapeProgress({ done: doneCount, total: gridItems.length })
      }
    }

    await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
    setScraping(false)
  }, [gridItems])

  // Auto-start scraping when entering grid step with pending items
  useEffect(() => {
    if (step === 'grid' && gridItems.length > 0 && gridItems.some(i => i.status === 'pending') && !scrapeStarted.current) {
      scrapeStarted.current = true
      scrapeAll()
    }
  }, [step, gridItems.length]) // eslint-disable-line react-hooks/exhaustive-deps

  // Auto-select successful items that actually have an image to work with
  useEffect(() => {
    const doneIds = gridItems.filter(i => i.status === 'done' && i.imageUrl).map(i => i.id)
    setGridSelected(new Set(doneIds))
  }, [gridItems.filter(i => i.status === 'done' && i.imageUrl).length]) // eslint-disable-line react-hooks/exhaustive-deps

  const gridSuccessItems = gridItems.filter(i => i.status === 'done')
  const gridFailedCount = gridItems.filter(i => i.status === 'failed').length

  const goToTransform = () => {
    const imgs = gridItems
      .filter(i => gridSelected.has(i.id) && i.imageUrl)
      .map(i => ({ id: i.id, label: i.title || i.id, url: i.imageUrl! }))
    if (!imgs.length) { toast.error('Select at least one image'); return }
    setTransformImages(imgs)
    setTransformSelected(new Set(imgs.map(i => i.id)))
    unlock('transform')
    setStep('transform')
  }

  // Sanitize a title for use as a filename — strip filesystem-illegal chars,
  // collapse whitespace, cap length so Windows doesn't reject the file.
  const filenameFromTitle = (title: string) =>
    title.trim()
      .replace(/[\\/:*?"<>|]+/g, '')
      .replace(/\s+/g, ' ')
      .slice(0, 80) || 'image'

  // Return the currently-selected items in the same order they're displayed in
  // the grid: sorted by posted-time when available, with the user's chosen
  // direction (newest/oldest). Items without a parsed time fall to the bottom.
  // Used by Copy Titles + Download so the output matches what the user sees.
  const selectedInDisplayOrder = (): GridItem[] => {
    const filtered = gridItems.filter(i => gridSelected.has(i.id))
    const hasAnyTime = filtered.some(i => i.postedAgoHours != null)
    if (!hasAnyTime) return filtered
    return [...filtered].sort((a, b) => {
      const ah = a.postedAgoHours
      const bh = b.postedAgoHours
      if (ah == null && bh == null) return 0
      if (ah == null) return 1
      if (bh == null) return -1
      return postedSort === 'newest' ? ah - bh : bh - ah
    })
  }

  // Download every currently-selected loaded grid item as a single ZIP, with
  // each file named after the item's extracted title. Order matches the grid.
  const downloadSelectedGrid = async () => {
    const items = selectedInDisplayOrder().filter(i => i.imageUrl)
    if (!items.length) { toast.error('Select at least one image'); return }
    toast.info(`Bundling ${items.length} image${items.length !== 1 ? 's' : ''}…`)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      // Dedupe filenames if multiple items share a title.
      const seen = new Map<string, number>()
      // Fetch in small parallel batches so a long selection doesn't hammer the
      // browser's connection pool.
      const CONCURRENCY = 6
      let done = 0
      const queue = [...items]
      const worker = async () => {
        while (queue.length) {
          const item = queue.shift()!
          try {
            const res = await fetch(item.imageUrl!)
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const blob = await res.blob()
            const ext = (blob.type.split('/')[1] || 'png').replace('jpeg', 'jpg').replace(/[^a-z0-9]/gi, '')
            let base = filenameFromTitle(item.title)
            const n = (seen.get(base) ?? 0) + 1
            seen.set(base, n)
            const fileName = n === 1 ? `${base}.${ext}` : `${base} (${n}).${ext}`
            zip.file(fileName, blob)
          } catch (err) {
            console.error('Skipping', item.title, err)
          }
          done++
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, () => worker()))
      const out = await zip.generateAsync({ type: 'blob' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(out)
      a.download = `scraped-images-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      toast.success(`Downloaded ${done} image${done !== 1 ? 's' : ''}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bundle failed'
      toast.error(msg)
    }
  }

  // Download the cropped area of every selected item as PNGs in one ZIP. Each
  // design uses its own crop when it has one, otherwise the shared crop.
  // (The clipboard can only hold a single image, so "all at once" has to be
  // files rather than a copy.)
  const downloadSelectedCropped = async () => {
    const items = selectedInDisplayOrder().filter(i => i.imageUrl && (itemCrops[i.id] ?? crop))
    if (!items.length) { toast.error('Select at least one cropped image'); return }
    toast.info(`Cropping ${items.length} image${items.length !== 1 ? 's' : ''}…`)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      // Reserve filenames up front so numbering follows the grid order.
      const seen = new Map<string, number>()
      const queue = items.map((item, idx) => {
        const base = filenameFromTitle(item.title)
        const n = (seen.get(base) ?? 0) + 1
        seen.set(base, n)
        const prefix = String(idx + 1).padStart(String(items.length).length, '0')
        return { item, fileName: `${prefix} - ${n === 1 ? base : `${base} (${n})`}.png` }
      })
      let done = 0
      const worker = async () => {
        while (queue.length) {
          const { item, fileName } = queue.shift()!
          try {
            zip.file(fileName, await croppedPngBlob(item.imageUrl!, itemCrops[item.id] ?? crop))
            done++
          } catch (err) {
            console.error('Skipping', item.title, err)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(6, items.length) }, () => worker()))
      if (!done) throw new Error('No image could be cropped')
      const out = await zip.generateAsync({ type: 'blob' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(out)
      a.download = `cropped-designs-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      const failed = items.length - done
      toast.success(`Downloaded ${done} cropped image${done !== 1 ? 's' : ''}${failed ? ` (${failed} failed)` : ''}`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Bundle failed')
    }
  }

  // Bridge for the Auto Design Sender extension ("grab from ETSYcratch"): it
  // asks this page for the selected designs, then reads them one at a time as
  // PNG data URLs — cropped when a crop applies, the full image otherwise.
  const designBridgeRef = useRef<{
    list: () => { id: string; name: string; title: string; key: string }[]
    read: (id: string) => Promise<string>
  } | null>(null)
  designBridgeRef.current = {
    list: () => selectedInDisplayOrder().filter(i => i.imageUrl).map(i => ({
      id: i.id,
      name: filenameFromTitle(i.title),
      title: i.title,
      // Changes when the design is recropped, so a re-grab picks up the new cut.
      key: `${i.id}|${JSON.stringify(itemCrops[i.id] ?? crop ?? null)}`,
    })),
    read: async (id: string) => {
      const item = gridItems.find(i => i.id === id)
      if (!item?.imageUrl) throw new Error('Design not found')
      const blob = await croppedPngBlob(item.imageUrl, itemCrops[id] ?? crop)
      return await new Promise<string>((res, rej) => {
        const r = new FileReader()
        r.onload = () => res(r.result as string)
        r.onerror = () => rej(new Error('Could not read image'))
        r.readAsDataURL(blob)
      })
    },
  }
  useEffect(() => {
    const w = window as unknown as Record<string, unknown>
    w.__etsycratchDesigns = {
      list: () => designBridgeRef.current?.list() ?? [],
      read: (id: string) => designBridgeRef.current!.read(id),
    }
    return () => { delete w.__etsycratchDesigns }
  }, [])

  // Download just the extracted design PNGs of the selected items — pulls each
  // PNG via the proxy (avoids CORS on Amazon CDN), names each file by the row
  // title, and zips them. Items without an extractable PNG are skipped.
  const downloadSelectedPngs = async () => {
    const all = selectedInDisplayOrder()
    const items = all
      .map(i => ({ item: i, pngUrl: i.designPngUrl ?? designPngFromImageUrl(i.imageUrl) }))
      .filter((x): x is { item: GridItem; pngUrl: string } => !!x.pngUrl)
    if (!items.length) { toast.error('No PNGs available for the selected items'); return }
    const skipped = all.length - items.length
    toast.info(`Bundling ${items.length} PNG${items.length !== 1 ? 's' : ''}${skipped ? ` (skipping ${skipped} without PNG)` : ''}…`)
    try {
      const JSZip = (await import('jszip')).default
      const zip = new JSZip()
      const seen = new Map<string, number>()
      const CONCURRENCY = 6
      let done = 0, failed = 0
      const queue = [...items]
      const worker = async () => {
        while (queue.length) {
          const { item, pngUrl } = queue.shift()!
          try {
            // Route through weserv so the request bypasses Cloudflare/hotlink
            // protections and arrives with CORS headers attached.
            const res = await fetch(weservUrl(pngUrl))
            if (!res.ok) throw new Error(`HTTP ${res.status}`)
            const blob = await res.blob()
            let base = filenameFromTitle(item.title)
            const n = (seen.get(base) ?? 0) + 1
            seen.set(base, n)
            const fileName = n === 1 ? `${base}.png` : `${base} (${n}).png`
            zip.file(fileName, blob)
            done++
          } catch (err) {
            failed++
            console.error('PNG skipped', item.title, err)
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(CONCURRENCY, items.length) }, () => worker()))
      const out = await zip.generateAsync({ type: 'blob' })
      const a = document.createElement('a')
      a.href = URL.createObjectURL(out)
      a.download = `designs-${new Date().toISOString().slice(0, 10)}.zip`
      a.click()
      toast.success(`Downloaded ${done} PNG${done !== 1 ? 's' : ''}${failed ? `, ${failed} failed` : ''}`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Bundle failed'
      toast.error(msg)
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STEP 3: TRANSFORM
  // ═══════════════════════════════════════════════════════════════════════════

  const handleTransform = async () => {
    const toProcess = transformImages.filter(i => transformSelected.has(i.id))
    if (!toProcess.length) { toast.error('Select at least one image'); return }

    setTransforming(true)
    setTransformProgress({ done: 0, total: toProcess.length, current: '' })
    setResults([])

    // Build the final prompt once — same for every image in this batch.
    const userPrompt = prompt.trim() ||
      'Extract only the graphic design from this image. Remove the shirt/clothing and background completely. Output just the design artwork, keeping all details sharp and clean.'
    const transparencySuffix = 'IMPORTANT: Output as a PNG with a fully transparent background (alpha channel). No shirt, no fabric, no background color — just the isolated artwork on transparent alpha. Output format: PNG with transparency.'
    const finalPrompt = transformTransparent ? `${userPrompt}\n\n${transparencySuffix}` : userPrompt
    const modelEntry = KIE_TRANSFORM_MODELS.find(m => m.id === transformModel)

    // Process one image: load → crop → kie.ai → live-append to results.
    const processOne = async (img: typeof toProcess[number]): Promise<boolean> => {
      try {
        // 1️⃣ Fetch image as blob (avoids canvas taint from proxy URLs)
        const imgBlob   = await fetch(img.url).then(r => { if (!r.ok) throw new Error(`Fetch ${r.status}`); return r.blob() })
        const imgObjUrl = URL.createObjectURL(imgBlob)
        const srcImg    = await loadImg(imgObjUrl)
        URL.revokeObjectURL(imgObjUrl)

        // 2️⃣ Crop to the selected area (or full image if no crop set)
        const srcCanvas = cropToCanvas(srcImg, itemCrops[img.id] ?? crop)
        const croppedBase64 = srcCanvas.toDataURL('image/png').split(',')[1]
        if (!croppedBase64 || croppedBase64 === 'undefined') throw new Error('Could not read image pixels')

        // 3️⃣ Send to kie.ai with user-selected model
        const res = await fetch('/api/ai-transform', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            image: modelEntry?.supportsImage ? croppedBase64 : undefined,
            prompt: finalPrompt,
            model: transformModel,
            aspectRatio: transformAspectRatio,
            resolution: modelEntry?.resolutions?.includes(transformResolution) ? transformResolution : undefined,
          }),
        })

        if (!res.ok) {
          const errData = await res.json().catch(() => ({}))
          throw new Error(errData.error || `API error ${res.status}`)
        }

        const data = await res.json()
        if (!data.imageData) throw new Error('No image returned from API')

        const binary = atob(data.imageData)
        const bytes  = new Uint8Array(binary.length)
        for (let j = 0; j < binary.length; j++) bytes[j] = binary.charCodeAt(j)
        const resultBlob = new Blob([bytes], { type: 'image/png' })
        const afterUrl   = URL.createObjectURL(resultBlob)

        // beforeUrl shows the cropped area for comparison
        const beforeBlob = await new Promise<Blob>((res, rej) => srcCanvas.toBlob(b => b ? res(b) : rej(), 'image/png'))
        const beforeUrl  = URL.createObjectURL(beforeBlob)

        // Live-append so the user sees this card pop in immediately.
        setResults(prev => [...prev, { id: img.id, label: img.label, beforeUrl, afterUrl, blob: resultBlob }])
        return true
      } catch (err) {
        console.error('Transform failed:', img.label, err)
        const msg = err instanceof Error ? err.message : 'unknown error'
        toast.error(`Failed: ${img.label} — ${msg}`)
        return false
      }
    }

    // Worker pool: process up to CONCURRENCY images in parallel so the user
    // sees results stream in rather than waiting for the whole batch.
    const CONCURRENCY = 3
    const queue = [...toProcess]
    let doneCount = 0
    let successCount = 0

    const worker = async () => {
      while (queue.length > 0) {
        const img = queue.shift()!
        setTransformProgress(p => ({ ...p, current: img.label }))
        const ok = await processOne(img)
        if (ok) successCount++
        doneCount++
        setTransformProgress({ done: doneCount, total: toProcess.length, current: queue[0]?.label ?? '' })
      }
    }

    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, toProcess.length) }, () => worker()))

    setTransforming(false)
    if (successCount > 0) {
      toast.success(`${successCount} of ${toProcess.length} images transformed`)
      unlock('studio')
      unlock('results')
      setStep('results')
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  STEP 4: EXPORT / DOWNLOAD
  // ═══════════════════════════════════════════════════════════════════════════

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

  // Track which results are currently being uploaded to Canva — disables the
  // per-card button + shows a spinner inline.
  const [canvaUploading, setCanvaUploading] = useState<Set<string>>(new Set())

  // Convert a blob to a base64 string (no data URL prefix), needed by Canva upload route.
  const blobToBase64 = (blob: Blob) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => {
      const s = String(reader.result ?? '')
      const idx = s.indexOf(',')
      resolve(idx >= 0 ? s.slice(idx + 1) : s)
    }
    reader.onerror = () => reject(new Error('Read failed'))
    reader.readAsDataURL(blob)
  })

  // Open the Canva OAuth flow in a popup window. Resolves true when the popup
  // signals success via postMessage; rejects on error or user cancellation.
  // Keeps the main window intact so component state (results, etc.) survives.
  const authorizeCanvaInPopup = () => new Promise<boolean>((resolve, reject) => {
    const w = 520, h = 700
    const left = window.screenX + (window.outerWidth  - w) / 2
    const top  = window.screenY + (window.outerHeight - h) / 2
    const popup = window.open('/api/canva/auth', 'canva_auth',
      `popup=yes,width=${w},height=${h},left=${left},top=${top}`)
    if (!popup) { reject(new Error('Popup blocked — allow popups for this site')); return }

    let settled = false
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== window.location.origin) return
      const data = e.data as { source?: string; status?: 'ok' | 'error'; message?: string }
      if (data?.source !== 'canva_auth') return
      settled = true
      window.removeEventListener('message', onMessage)
      clearInterval(closedPoll)
      if (data.status === 'ok') resolve(true)
      else reject(new Error(data.message || 'Canva auth failed'))
    }
    window.addEventListener('message', onMessage)

    // Detect user closing the popup without finishing auth.
    const closedPoll = setInterval(() => {
      if (popup.closed && !settled) {
        clearInterval(closedPoll)
        window.removeEventListener('message', onMessage)
        reject(new Error('Canva auth window closed'))
      }
    }, 500)
  })

  const sendOneToCanva = async (r: TransformResult) => {
    setCanvaUploading(prev => new Set(prev).add(r.id))
    try {
      const base64 = await blobToBase64(r.blob)
      const attemptUpload = () => fetch('/api/canva/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image: base64, name: r.label.slice(0, 50) }),
      })

      let res = await attemptUpload()
      if (res.status === 401) {
        // No token yet — auth via popup, then retry the upload in-place.
        toast.info('Authorizing with Canva…')
        await authorizeCanvaInPopup()
        res = await attemptUpload()
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.error || `HTTP ${res.status}`)
      }
      const data = await res.json() as { assetId: string; name: string }
      // Remember the asset ID so we can verify it later from the UI.
      setResults(prev => prev.map(p => p.id === r.id ? { ...p, canvaAssetId: data.assetId } : p))
      toast.success(`Uploaded "${data.name}" to Canva — check your Uploads folder`)
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Canva upload failed'
      toast.error(`Canva: ${msg}`)
    } finally {
      setCanvaUploading(prev => { const n = new Set(prev); n.delete(r.id); return n })
    }
  }

  // Fetch the asset from Canva by ID and show owner/team info — used to
  // diagnose "uploaded but I can't find it" complaints. The owner ids tell us
  // which account the upload actually landed in.
  const verifyCanvaAsset = async (r: TransformResult) => {
    if (!r.canvaAssetId) { toast.error('No Canva upload to verify yet'); return }
    try {
      const res = await fetch('/api/canva/verify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ assetId: r.canvaAssetId }),
      })
      if (!res.ok) {
        const err = await res.json().catch(() => ({}))
        throw new Error(err.error || `HTTP ${res.status}`)
      }
      const data = await res.json() as {
        asset?: { id: string; name: string; owner?: { user_id?: string; team_id?: string }; thumbnail?: { url?: string } }
      }
      const a = data.asset
      if (!a) throw new Error('Canva returned no asset')
      const owner = a.owner ?? {}
      const detail = `name="${a.name}" · user=${owner.user_id ?? '?'} · team=${owner.team_id ?? '(none)'}`
      toast.success(`Canva confirms asset exists — ${detail}`, { duration: 12000 })
      if (a.thumbnail?.url) {
        console.info('[canva verify] thumbnail:', a.thumbnail.url, 'asset:', a)
      } else {
        console.info('[canva verify] asset:', a)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Verify failed'
      toast.error(`Verify failed: ${msg}`)
    }
  }

  const sendAllToCanva = async () => {
    if (!results.length) return
    let ok = 0
    for (const r of results) {
      // Sequential — Canva caps asset uploads at 30/min/user, so going one at a
      // time keeps us well under the limit even for big batches.
      try {
        await sendOneToCanva(r)
        ok++
      } catch { /* per-item toast already shown */ }
    }
    if (ok > 0) {
      toast.success(`${ok} of ${results.length} designs uploaded — opening Canva Uploads…`)
      // Open the Uploads folder so the user can see/use the assets immediately.
      window.open('https://www.canva.com/folder/uploads', '_blank', 'noopener,noreferrer')
    }
  }

  const compareResult = compareId ? results.find(r => r.id === compareId) : null

  // ── Reset / start over ──────────────────────────────────────────────────────
  const startOver = () => {
    setStep('upload')
    setUnlocked(new Set(['upload']))
    setFileName('')
    setGridItems([])
    setGridSelected(new Set())
    setScraping(false)
    scrapeStarted.current = false
    setTransformImages([])
    setTransformSelected(new Set())
    setPrompt('')
    setResults([])
    setCompareId(null)
  }

  // ═══════════════════════════════════════════════════════════════════════════
  //  RENDER
  // ═══════════════════════════════════════════════════════════════════════════

  return (
    <div className="flex flex-col min-h-screen">

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <header className="bg-[#161618] border-b border-[#2a2a2a] px-5 py-3 flex items-center gap-4">
        <div className="w-9 h-9 rounded-lg bg-purple-600 flex items-center justify-center shrink-0">
          <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
        </div>
        <div className="min-w-0">
          <h1 className="text-lg font-bold text-white">ETSYcratch</h1>
          {fileName && <p className="text-xs text-gray-500 truncate">{fileName}</p>}
        </div>
        <div className="flex-1" />

        {/* Stats */}
        {gridItems.length > 0 && (
          <div className="flex items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-full bg-[#1e1e20] text-gray-400">
              {gridItems.length} URLs
            </span>
            {gridSuccessItems.length > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-green-500/10 text-green-400">
                {gridSuccessItems.length} images
              </span>
            )}
            {results.length > 0 && (
              <span className="px-2.5 py-1 rounded-full bg-purple-500/10 text-purple-400">
                {results.length} transformed
              </span>
            )}
          </div>
        )}

        {step !== 'upload' && (
          <button onClick={startOver}
            className="text-xs text-gray-500 hover:text-white px-3 py-1.5 rounded-lg hover:bg-[#2a2a2a] transition-colors">
            New Project
          </button>
        )}

        <button
          onClick={() => router.push('/settings')}
          className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-white hover:bg-[#2a2a2a] transition-colors"
          title="AI Models & API Keys"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10.325 4.317c.426-1.756 2.924-1.756 3.35 0a1.724 1.724 0 002.573 1.066c1.543-.94 3.31.826 2.37 2.37a1.724 1.724 0 001.065 2.572c1.756.426 1.756 2.924 0 3.35a1.724 1.724 0 00-1.066 2.573c.94 1.543-.826 3.31-2.37 2.37a1.724 1.724 0 00-2.572 1.065c-.426 1.756-2.924 1.756-3.35 0a1.724 1.724 0 00-2.573-1.066c-1.543.94-3.31-.826-2.37-2.37a1.724 1.724 0 00-1.065-2.572c-1.756-.426-1.756-2.924 0-3.35a1.724 1.724 0 001.066-2.573c-.94-1.543.826-3.31 2.37-2.37.996.608 2.296.07 2.572-1.065z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
          </svg>
        </button>
      </header>

      {/* ── Step Bar ────────────────────────────────────────────────────────── */}
      <StepBar current={step} onStep={setStep} unlocked={unlocked} />

      {/* ── Progress bar (scraping) ─────────────────────────────────────────── */}
      {scraping && (
        <div className="w-full bg-[#1a1a1a]">
          <div className="h-1 bg-purple-500 transition-all duration-300"
            style={{ width: `${scrapeProgress.total > 0 ? (scrapeProgress.done / scrapeProgress.total) * 100 : 0}%` }} />
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 1: UPLOAD
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'upload' && (
        <div className="flex-1 flex items-center justify-center px-5 py-10">
          <div className="w-full max-w-5xl space-y-8">
            <div className="text-center space-y-2">
              <h2 className="text-2xl font-bold text-white">Import your data</h2>
              <p className="text-gray-500 text-sm">Paste URLs directly, or upload a Google product export / Twitter export</p>
            </div>

            {/* ── Paste URLs (above the file dropzones) ──────────────────────── */}
            <div className="space-y-3">
              <div className="flex items-center gap-2 px-1">
                <div className="w-7 h-7 rounded-lg bg-[#1e1e20] border border-[#333] flex items-center justify-center">
                  <svg className="w-4 h-4 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                  </svg>
                </div>
                <p className="text-sm font-semibold text-gray-200">Paste URLs</p>
                <span className="text-[10px] text-gray-500">— one per line, or paste rows copied from Excel / Sheets / CSV</span>
              </div>
              <div className="rounded-2xl border border-[#333] bg-[#131315] p-4 space-y-3">
                <textarea
                  value={pasteUrls}
                  onChange={e => setPasteUrls(e.target.value)}
                  placeholder={'Paste rows from Excel/Sheets here (tabs between columns will be detected),\nor a plain URL list:\n\nhttps://example.com/product/123\nhttps://etsy.com/listing/456'}
                  rows={4}
                  className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 placeholder-gray-600 resize-y focus:outline-none focus:border-purple-500 transition-colors font-mono"
                />
                <div className="flex items-center justify-between gap-3">
                  <p className="text-[11px] text-gray-600">
                    {pasteUrls.trim() ? `${(pasteUrls.match(/https?:\/\/[^\s"'<>]+/gi) ?? []).length} URL${(pasteUrls.match(/https?:\/\/[^\s"'<>]+/gi) ?? []).length !== 1 ? 's' : ''} detected` : 'Detects http(s) URLs automatically'}
                  </p>
                  <button onClick={handleExtractUrls}
                    disabled={!pasteUrls.trim() || pasteLoading}
                    className="px-4 py-2 rounded-xl text-sm font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
                    {pasteLoading ? (
                      <>
                        <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                        Extracting…
                      </>
                    ) : (
                      <>
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                        </svg>
                        Extract & Continue
                      </>
                    )}
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {/* ── Google / product list dropzone ──────────────────────────── */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 px-1">
                  <div className="w-7 h-7 rounded-lg bg-[#1e1e20] border border-[#333] flex items-center justify-center">
                    <svg className="w-4 h-4" viewBox="0 0 24 24" fill="none">
                      <path d="M21.35 11.1H12v3.2h5.35c-.5 2.4-2.55 4.1-5.35 4.1A6.4 6.4 0 015.65 12 6.4 6.4 0 0112 5.6c1.55 0 2.95.55 4.05 1.6L18.4 4.85A9.6 9.6 0 0012 2.4 9.6 9.6 0 002.4 12 9.6 9.6 0 0012 21.6c5.5 0 9.55-3.85 9.55-9.5 0-.55-.05-1.1-.2-1z" fill="#fff"/>
                    </svg>
                  </div>
                  <p className="text-sm font-semibold text-gray-200">Google product list</p>
                </div>

                <div
                  {...getRootProps()}
                  className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all min-h-[260px] flex flex-col items-center justify-center ${
                    uploadLoading
                      ? 'border-purple-400 bg-purple-500/10 cursor-not-allowed'
                      : isDragActive
                      ? 'border-purple-500 bg-purple-500/10'
                      : 'border-[#333] hover:border-[#555] hover:bg-[#1a1a1a]'
                  }`}
                >
                  <input {...getInputProps()} />
                  {uploadLoading ? (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-purple-500/20 flex items-center justify-center mb-4">
                        <svg className="w-7 h-7 text-purple-400 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                      </div>
                      <p className="text-base font-semibold text-gray-200">Parsing file&hellip;</p>
                      <p className="text-xs text-gray-500 mt-1">Extracting product URLs</p>
                    </>
                  ) : (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-[#1e1e20] border border-[#333] flex items-center justify-center mb-4">
                        <svg className="w-7 h-7 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                        </svg>
                      </div>
                      <p className="text-base font-semibold text-gray-200">
                        {isDragActive ? 'Drop your file here' : 'Drop a CSV, Excel, or PNG file'}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">.csv, .xlsx, .xls, .png</p>
                      <p className="text-[11px] text-gray-500 mt-3">CSV / Excel must include full product links (https://). Export link URLs, not just names and prices. Image URLs are optional.</p>
                    </>
                  )}
                </div>
              </div>

              {/* ── Amazon product list dropzone ─────────────────────────────── */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 px-1">
                  <div className="w-7 h-7 rounded-lg bg-[#1e1e20] border border-[#333] flex items-center justify-center">
                    <span className="font-black text-[14px] leading-none text-yellow-500">a</span>
                  </div>
                  <p className="text-sm font-semibold text-gray-200">Amazon product list</p>
                </div>

                <div
                  {...amazonDropzone.getRootProps()}
                  className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all min-h-[260px] flex flex-col items-center justify-center ${
                    amazonLoading
                      ? 'border-yellow-400 bg-yellow-500/10 cursor-not-allowed'
                      : amazonDropzone.isDragActive
                      ? 'border-yellow-500 bg-yellow-500/10'
                      : 'border-[#333] hover:border-[#555] hover:bg-[#1a1a1a]'
                  }`}
                >
                  <input {...amazonDropzone.getInputProps()} />
                  {amazonLoading ? (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-yellow-500/20 flex items-center justify-center mb-4">
                        <svg className="w-7 h-7 text-yellow-400 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                      </div>
                      <p className="text-base font-semibold text-gray-200">Parsing file&hellip;</p>
                      <p className="text-xs text-gray-500 mt-1">Extracting Amazon listings</p>
                    </>
                  ) : (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-[#1e1e20] border border-[#333] flex items-center justify-center mb-4">
                        <span className="font-black text-[22px] leading-none text-yellow-500">a</span>
                      </div>
                      <p className="text-base font-semibold text-gray-200">
                        {amazonDropzone.isDragActive ? 'Drop your file here' : 'Drop an Amazon Excel or JSON'}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">.csv, .xlsx, .xls, .json</p>
                      <p className="text-[11px] text-gray-600 mt-3">Excel → cell scan · JSON → reads `ahref` + `img` directly</p>
                    </>
                  )}
                </div>
              </div>

              {/* ── Twitter / X dropzone ────────────────────────────────────── */}
              <div className="space-y-3">
                <div className="flex items-center gap-2 px-1">
                  <div className="w-7 h-7 rounded-lg bg-[#1e1e20] border border-[#333] flex items-center justify-center">
                    <svg className="w-3.5 h-3.5 text-white" viewBox="0 0 24 24" fill="currentColor">
                      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                    </svg>
                  </div>
                  <p className="text-sm font-semibold text-gray-200">Twitter / X export</p>
                </div>

                <div
                  {...xDropzone.getRootProps()}
                  className={`border-2 border-dashed rounded-2xl p-10 text-center cursor-pointer transition-all min-h-[260px] flex flex-col items-center justify-center ${
                    xLoading
                      ? 'border-sky-400 bg-sky-500/10 cursor-not-allowed'
                      : xDropzone.isDragActive
                      ? 'border-sky-500 bg-sky-500/10'
                      : 'border-[#333] hover:border-[#555] hover:bg-[#1a1a1a]'
                  }`}
                >
                  <input {...xDropzone.getInputProps()} />
                  {xLoading ? (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-sky-500/20 flex items-center justify-center mb-4">
                        <svg className="w-7 h-7 text-sky-400 animate-spin" fill="none" viewBox="0 0 24 24">
                          <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                          <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
                        </svg>
                      </div>
                      <p className="text-base font-semibold text-gray-200">Parsing file&hellip;</p>
                      <p className="text-xs text-gray-500 mt-1">Extracting tweet rows</p>
                    </>
                  ) : (
                    <>
                      <div className="w-14 h-14 rounded-2xl bg-[#1e1e20] border border-[#333] flex items-center justify-center mb-4">
                        <svg className="w-7 h-7 text-gray-500" fill="currentColor" viewBox="0 0 24 24">
                          <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                        </svg>
                      </div>
                      <p className="text-base font-semibold text-gray-200">
                        {xDropzone.isDragActive ? 'Drop your file here' : 'Drop an X / Twitter Excel'}
                      </p>
                      <p className="text-xs text-gray-500 mt-1">.csv, .xlsx, .xls</p>
                      <p className="text-[11px] text-gray-600 mt-3">Expects columns: Creation Time, Like Count, View Count, Tweet URL, External URLs</p>
                    </>
                  )}
                </div>
              </div>
            </div>

            {/* Pipeline steps hint */}
            <div className="grid grid-cols-4 gap-3">
              {[
                { n: '1', label: 'Upload', desc: 'CSV / Excel / PNG' },
                { n: '2', label: 'Scrape', desc: 'Fetch product images' },
                { n: '3', label: 'Transform', desc: 'AI-powered editing' },
                { n: '4', label: 'Export', desc: 'Download results' },
              ].map(s => (
                <div key={s.n} className="bg-[#161618] border border-[#2a2a2a] rounded-xl p-4 text-center">
                  <div className="w-7 h-7 rounded-full bg-purple-600/20 text-purple-400 text-xs font-bold flex items-center justify-center mx-auto mb-2">{s.n}</div>
                  <p className="text-sm font-medium text-gray-300">{s.label}</p>
                  <p className="text-xs text-gray-600 mt-0.5">{s.desc}</p>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 2: SCRAPE / IMAGE GRID
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'grid' && (() => {
        const counts = {
          all: gridItems.length,
          loaded: gridItems.filter(i => i.status === 'done').length,
          loading: gridItems.filter(i => i.status === 'pending' || i.status === 'scraping').length,
          failed: gridItems.filter(i => i.status === 'failed').length,
        }
        // Multi-keyword: split by comma, trim, deduplicate, filter empty
        const keywords = [...new Set(keyword.split(',').map(k => k.trim().toLowerCase()).filter(Boolean))]
        const hasKeywords = keywords.length > 0
        // Per-keyword stats
        const kwStats = keywords.map(kw => ({
          kw,
          matchIds: new Set(gridItems.filter(i => i.title.toLowerCase().includes(kw)).map(i => i.id)),
        }))
        // A design matches if its title contains ANY keyword
        const kwMatchIds = new Set(kwStats.flatMap(s => [...s.matchIds]))

        const baseVisible = gridFilter === 'all' ? gridItems
          : gridFilter === 'loaded' ? gridItems.filter(i => i.status === 'done')
          : gridFilter === 'loading' ? gridItems.filter(i => i.status === 'pending' || i.status === 'scraping')
          : gridItems.filter(i => i.status === 'failed')
        const afterKeyword = keywordFilter && hasKeywords ? baseVisible.filter(i => kwMatchIds.has(i.id)) : baseVisible
        // Posted-time filter: keep items whose age (in hours) is <= the threshold.
        // Items without a parsed time are dropped when a filter is active.
        const afterTime = postedWithinHours == null
          ? afterKeyword
          : afterKeyword.filter(i => i.postedAgoHours != null && i.postedAgoHours <= postedWithinHours)
        // Posted-time sort: apply only when the CSV had time data. Items with no
        // parsed time sink to the bottom regardless of direction.
        const hasAnyTime = afterTime.some(i => i.postedAgoHours != null)
        const sorted = hasAnyTime
          ? [...afterTime].sort((a, b) => {
              const ah = a.postedAgoHours
              const bh = b.postedAgoHours
              if (ah == null && bh == null) return 0
              if (ah == null) return 1
              if (bh == null) return -1
              return postedSort === 'newest' ? ah - bh : bh - ah
            })
          : afterTime
        // Hide-duplicates filter: keep only the first item per normalized title
        // (which is now the newest/oldest depending on sort).
        const afterDupes = hideDuplicates
          ? (() => {
              const seen = new Set<string>()
              return sorted.filter(i => {
                const key = i.title.trim().toLowerCase()
                if (seen.has(key)) return false
                seen.add(key)
                return true
              })
            })()
          : sorted
        // PNG-only filter: keep items whose current image URL is an Amazon
        // composite from which a transparent design PNG can be extracted.
        // Works for both Amazon CSV imports and successful Amazon scrapes.
        const afterPng = pngOnly
          ? afterDupes.filter(i => !!(i.designPngUrl ?? designPngFromImageUrl(i.imageUrl)))
          : afterDupes
        // Shirt-Only filter: keep only items whose image URL ends with
        // `-shirt.<ext>` (mockup-CDN convention).
        const afterShirt = shirtOnly
          ? afterPng.filter(i => imageUrlIsShirt(i.imageUrl))
          : afterPng
        // Amazon-metadata filters — each one only filters when active (non-null
        // input). Items with missing metadata pass through the price/BSR/score
        // filters because they have nothing to compare against.
        const afterMeta = afterShirt.filter(i => {
          const m = i.amzMeta
          if (maxBsr != null && m?.bsr != null && m.bsr > maxBsr) return false
          if (minScore != null && m?.score != null && m.score < minScore) return false
          if (maxPrice != null && m?.price) {
            const num = parseFloat(m.price.replace(/[^0-9.]/g, ''))
            if (Number.isFinite(num) && num > maxPrice) return false
          }
          if (brandFilter.trim() && (!m?.brand || !m.brand.toLowerCase().includes(brandFilter.trim().toLowerCase()))) return false
          return true
        })
        // Selected-only filter: when on, hide everything that's not currently ticked.
        const visible = showSelectedOnly ? afterMeta.filter(i => gridSelected.has(i.id)) : afterMeta

        const allVisible = visible.filter(i => i.status === 'done')
        const allVisibleSelected = allVisible.length > 0 && allVisible.every(i => gridSelected.has(i.id))

        const countDuplicates = () => {
          const map = new Map<string, number>()
          for (const item of gridItems) {
            const t = item.title.trim().toLowerCase()
            map.set(t, (map.get(t) ?? 0) + 1)
          }
          const result = [...map.entries()].filter(([,c]) => c > 1).map(([title, count]) => ({ title, count })).sort((a,b) => b.count - a.count)
          setDupes(result)
          setShowDupes(true)
          if (!result.length) toast.info('No duplicate titles found')
        }

        const handleCropMouseDown = (e: React.MouseEvent, el: HTMLDivElement, itemId: string) => {
          if (!cropMode) return
          // Recropping one design: only that card accepts the drag.
          if (cropTargetId && cropTargetId !== itemId) return
          e.preventDefault()
          cropDragRef.current = { startX: e.clientX, startY: e.clientY, currentX: e.clientX, currentY: e.clientY, active: true, el }
          setLiveCrop(null)
        }
        const handleCropMouseMove = (e: React.MouseEvent) => {
          if (!cropMode || !cropDragRef.current.active || !cropDragRef.current.el) return
          cropDragRef.current.currentX = e.clientX
          cropDragRef.current.currentY = e.clientY
          const { left, top, width, height } = cropDragRef.current.el.getBoundingClientRect()
          const d = cropDragRef.current
          setLiveCrop({
            x: Math.max(0, (Math.min(d.startX, d.currentX) - left) / width * 100),
            y: Math.max(0, (Math.min(d.startY, d.currentY) - top) / height * 100),
            w: Math.min(100, (Math.abs(d.currentX - d.startX)) / width * 100),
            h: Math.min(100, (Math.abs(d.currentY - d.startY)) / height * 100),
          })
        }
        const handleCropMouseUp = () => {
          if (!cropMode || !cropDragRef.current.active) return
          cropDragRef.current.active = false
          if (liveCrop && liveCrop.w > 2 && liveCrop.h > 2) {
            if (cropTargetId) {
              const id = cropTargetId
              setItemCrops(prev => ({ ...prev, [id]: liveCrop }))
              setCropTargetId(null); setCropMode(false)
              toast.success('Crop saved for this design only')
            } else {
              setCrop(liveCrop); saveCropLS(liveCrop); setCropMode(false)
              toast.success('Crop saved — applied to all designs')
            }
          }
          setLiveCrop(null)
        }

        // Copy just the cropped area of one design to the clipboard as a PNG.
        // The blob is handed over as a promise so the clipboard write still
        // counts as part of the click while the image loads.
        const copyCroppedImage = async (src: string, rect: CropRect) => {
          try {
            await navigator.clipboard.write([
              new ClipboardItem({ 'image/png': croppedPngBlob(src, rect) }),
            ])
            toast.success('Cropped image copied — paste it anywhere')
          } catch (err) {
            console.error('Copy cropped image failed', err)
            toast.error('Could not copy the cropped image')
          }
        }

        const handleAiExplain = async (itemId: string, title: string) => {
          if (aiExplain?.loading) return
          setAiExplain({ id: itemId, title, text: '', loading: true })
          try {
            const res = await fetch('/api/ai-transform', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                image: '',
                prompt: `Analyze this t-shirt design title: "${title}".
In 2-3 short sentences explain:
1. What the design means or references
2. Who is the target audience / niche
Reply concisely, no markdown.`,
                model: 'gemini-text',
              }),
            })
            if (!res.ok) throw new Error('API error')
            const data = await res.json() as { text?: string }
            setAiExplain({ id: itemId, title, text: data.text || 'No response', loading: false })
          } catch {
            setAiExplain({ id: itemId, title, text: 'Failed to analyze', loading: false })
          }
        }

        return (
          <div className="flex-1 flex flex-col overflow-hidden">
            {/* ── Toolbar ── */}
            <div className="bg-[#161618] border-b border-[#2a2a2a] px-4 py-2.5 flex items-center gap-2 flex-wrap shrink-0">
              {/* file name */}
              <div className="flex items-center gap-2">
                <svg className="w-4 h-4 text-gray-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                <span className="text-sm text-gray-300 font-medium max-w-[180px] truncate">{fileName}</span>
              </div>

              <div className="h-5 w-px bg-[#333]" />

              {/* Set Crop */}
              <button
                onClick={() => { setCropTargetId(null); setLiveCrop(null); if (cropMode) { setCropMode(false) } else { setCropMode(true); toast.info('Drag on any image to set crop area') } }}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                  cropMode ? 'bg-blue-600 border-blue-600 text-white'
                  : crop ? 'bg-blue-500/10 border-blue-500/30 text-blue-400 hover:bg-blue-500/20'
                  : 'bg-[#1e1e20] border-[#333] text-gray-300 hover:bg-[#2a2a2a]'
                }`}>
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
                </svg>
                {cropMode ? 'Cancel Crop' : 'Set Crop'}
              </button>

              {crop && !cropMode && (
                <>
                  {/* Show Crop Only toggle */}
                  <button onClick={() => setShowCropOnly(v => !v)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors border ${
                      showCropOnly
                        ? 'bg-blue-600 border-blue-600 text-white'
                        : 'bg-[#1e1e20] border-[#333] text-blue-400 hover:bg-blue-500/10'
                    }`}>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </svg>
                    {showCropOnly ? 'Show Full' : 'Show Crop Only'}
                  </button>
                  <button onClick={() => { setCrop(null); saveCropLS(null); setItemCrops({}); setShowCropOnly(false); toast.success('Crop cleared') }}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-400 hover:text-red-400 hover:bg-red-500/10 transition-colors">
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                    Clear Crop
                  </button>
                </>
              )}

              {/* Count Duplicates */}
              <button onClick={countDuplicates}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors">
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                </svg>
                Count Duplicates
              </button>

              {/* Hide Duplicates toggle — keeps only first item per unique title */}
              <button onClick={() => setHideDuplicates(v => !v)}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                  hideDuplicates
                    ? 'bg-purple-600 text-white border border-purple-500'
                    : 'bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333]'
                }`}>
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                </svg>
                {hideDuplicates ? 'Show All' : 'Hide Duplicates'}
              </button>

              {/* Show selected only toggle */}
              <button
                onClick={() => setShowSelectedOnly(v => !v)}
                disabled={gridSelected.size === 0 && !showSelectedOnly}
                title={showSelectedOnly ? 'Showing only ticked items — click to show all' : 'Filter to only ticked items'}
                className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                  showSelectedOnly
                    ? 'bg-purple-600 text-white border border-purple-500'
                    : 'bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333]'
                }`}>
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                </svg>
                {showSelectedOnly ? 'Show All' : `Selected Only${gridSelected.size > 0 ? ` (${gridSelected.size})` : ''}`}
              </button>

              {/* PNG-only toggle — only shown when at least one item has a design PNG */}
              {gridItems.some(i => i.designPngUrl ?? designPngFromImageUrl(i.imageUrl)) && (() => {
                const pngCount = gridItems.filter(i => i.designPngUrl ?? designPngFromImageUrl(i.imageUrl)).length
                return (
                  <button
                    onClick={() => setPngOnly(v => !v)}
                    title={pngOnly ? 'Showing only items with a design PNG — click to show all' : 'Filter to items with a transparent design PNG'}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      pngOnly
                        ? 'bg-cyan-600 text-white border border-cyan-500'
                        : 'bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333]'
                    }`}>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                    {pngOnly ? 'Show All' : `PNG Only (${pngCount})`}
                  </button>
                )
              })()}

              {/* Shirt-only toggle — only shown when at least one item's
                  image URL ends with `-shirt.<ext>` (mockup-CDN convention). */}
              {gridItems.some(i => imageUrlIsShirt(i.imageUrl)) && (() => {
                const shirtCount = gridItems.filter(i => imageUrlIsShirt(i.imageUrl)).length
                return (
                  <button
                    onClick={() => setShirtOnly(v => !v)}
                    title={shirtOnly ? 'Showing only shirt mockups — click to show all' : 'Filter to items whose image URL ends with -shirt.<ext>'}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                      shirtOnly
                        ? 'bg-pink-600 text-white border border-pink-500'
                        : 'bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333]'
                    }`}>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 3l-4 4-4-4M5 8l3-3v6l-3 3v-6zm14 0l-3-3v6l3 3v-6zM8 8l4 4 4-4v13H8V8z" />
                    </svg>
                    {shirtOnly ? 'Show All' : `Shirt Only (${shirtCount})`}
                  </button>
                )
              })()}

              {/* Posted-within filter + sort — only shown when the CSV had a time column */}
              {gridItems.some(i => i.postedAgoHours != null) && (
                <>
                  <div className="flex items-center gap-1.5 px-2 py-1 rounded-lg text-xs bg-[#1e1e20] border border-[#333]">
                    <svg className="w-3.5 h-3.5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <select
                      value={postedWithinHours ?? 'all'}
                      onChange={e => setPostedWithinHours(e.target.value === 'all' ? null : Number(e.target.value))}
                      className="bg-transparent text-gray-300 text-xs focus:outline-none cursor-pointer pr-1"
                    >
                      <option value="all">Posted: any time</option>
                      <option value={1}>Posted &lt; 1h</option>
                      <option value={6}>Posted &lt; 6h</option>
                      <option value={12}>Posted &lt; 12h</option>
                      <option value={24}>Posted &lt; 24h</option>
                      <option value={72}>Posted &lt; 3 days</option>
                      <option value={168}>Posted &lt; 7 days</option>
                      <option value={720}>Posted &lt; 30 days</option>
                    </select>
                  </div>

                  {/* Sort direction toggle */}
                  <button
                    onClick={() => setPostedSort(s => s === 'newest' ? 'oldest' : 'newest')}
                    title={postedSort === 'newest' ? 'Showing newest first — click to flip' : 'Showing oldest first — click to flip'}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] text-gray-300 hover:bg-[#2a2a2a] border border-[#333] transition-colors"
                  >
                    {postedSort === 'newest' ? (
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h13M3 8h9m-9 4h6m4 0l4-4m0 0l4 4m-4-4v12" />
                      </svg>
                    ) : (
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4h13M3 8h9m-9 4h9m5-4v12m0 0l-4-4m4 4l4-4" />
                      </svg>
                    )}
                    {postedSort === 'newest' ? 'Newest first' : 'Oldest first'}
                  </button>
                </>
              )}

              {/* Amazon-metadata filters — only shown when at least one item has
                  metadata (i.e. the JSON import path was used). */}
              {gridItems.some(i => !!i.amzMeta) && (
                <div className="flex items-center gap-2 px-2 py-1 rounded-lg bg-[#1e1e20] border border-[#333]">
                  <span className="text-[10px] text-gray-500 uppercase tracking-wide shrink-0">Amazon</span>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-orange-400">BSR≤</span>
                    <input type="number" min={1} placeholder="any"
                      value={maxBsr ?? ''}
                      onChange={e => { const v = e.target.value.trim(); setMaxBsr(v ? Math.max(1, parseInt(v, 10) || 0) : null) }}
                      className="w-16 bg-[#0f0f11] border border-[#333] rounded text-xs text-gray-200 text-center py-0.5 focus:outline-none focus:border-orange-500"
                      title="Hide items with BSR (best-seller rank) higher than this — lower BSR = more popular" />
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-teal-400">Score≥</span>
                    <input type="number" min={0} step={0.1} placeholder="any"
                      value={minScore ?? ''}
                      onChange={e => { const v = e.target.value.trim(); setMinScore(v ? Math.max(0, parseFloat(v) || 0) : null) }}
                      className="w-12 bg-[#0f0f11] border border-[#333] rounded text-xs text-gray-200 text-center py-0.5 focus:outline-none focus:border-teal-500"
                      title="Hide items with niche score lower than this" />
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-green-400">Price≤</span>
                    <input type="number" min={0} step={0.01} placeholder="any"
                      value={maxPrice ?? ''}
                      onChange={e => { const v = e.target.value.trim(); setMaxPrice(v ? Math.max(0, parseFloat(v) || 0) : null) }}
                      className="w-14 bg-[#0f0f11] border border-[#333] rounded text-xs text-gray-200 text-center py-0.5 focus:outline-none focus:border-green-500"
                      title="Hide items priced above this (numeric, no $)" />
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-[10px] text-blue-400">Brand</span>
                    <input type="text" placeholder="contains…"
                      value={brandFilter}
                      onChange={e => setBrandFilter(e.target.value)}
                      className="w-24 bg-[#0f0f11] border border-[#333] rounded text-xs text-gray-200 px-2 py-0.5 focus:outline-none focus:border-blue-500"
                      title="Show only items whose brand contains this text (case-insensitive)" />
                  </div>
                  {(maxBsr != null || minScore != null || maxPrice != null || brandFilter.trim()) && (
                    <button
                      onClick={() => { setMaxBsr(null); setMinScore(null); setMaxPrice(null); setBrandFilter('') }}
                      title="Clear all Amazon filters"
                      className="text-[10px] text-gray-500 hover:text-red-400 transition-colors px-1">×</button>
                  )}
                </div>
              )}

              {/* Select all */}
              <button
                onClick={() => {
                  if (allVisibleSelected) { setGridSelected(prev => { const n = new Set(prev); allVisible.forEach(i => n.delete(i.id)); return n }) }
                  else { setGridSelected(prev => { const n = new Set(prev); allVisible.forEach(i => n.add(i.id)); return n }) }
                }}
                disabled={allVisible.length === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors disabled:opacity-40 disabled:cursor-not-allowed">
                {allVisibleSelected ? 'Deselect all' : 'Select all'}
              </button>

              <div className="flex-1" />

              {scraping && <span className="text-xs text-gray-500">Loading {scrapeProgress.done}/{scrapeProgress.total}…</span>}
              {!scraping && gridFailedCount > 0 && (
                <button
                  onClick={() => {
                    setGridItems(prev => prev.map(p => p.status === 'failed' ? { ...p, status: 'pending', error: null } : p))
                    scrapeStarted.current = false
                  }}
                  title={`Re-scrape ${gridFailedCount} failed item${gridFailedCount !== 1 ? 's' : ''} — uses longer delays + rotating User-Agents to bypass Amazon rate-limit cooldown`}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-yellow-500/10 border border-yellow-500/40 text-yellow-300 hover:bg-yellow-500/20 transition-colors">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  Retry Failed ({gridFailedCount})
                </button>
              )}

              {/* Filter tabs */}
              {(['all','loaded','loading','failed'] as const).map(tab => (
                <button key={tab} onClick={() => setGridFilter(tab)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors capitalize ${
                    gridFilter === tab
                      ? tab === 'failed' ? 'bg-red-600 text-white' : 'bg-purple-600 text-white'
                      : 'text-gray-400 hover:text-white hover:bg-[#2a2a2a]'
                  }`}>
                  {tab === 'all' ? 'All' : tab.charAt(0).toUpperCase() + tab.slice(1)} ({counts[tab]})
                </button>
              ))}
            </div>

            {/* Crop mode banner */}
            {cropMode && (
              <div className="bg-blue-600/20 border-b border-blue-500/30 px-4 py-1.5 text-center text-xs text-blue-300 shrink-0">
                {cropTargetId
                  ? 'Drag on the highlighted design to set its own crop — the other designs keep the shared crop'
                  : 'Drag on any image to define the crop area — saved automatically for future sessions'}
              </div>
            )}

            {/* Range selector — visible above the grid (always shown when at
                least one image has loaded). Ticks the first N items in display
                order, useful for "download first 50" workflows. */}
            {counts.loaded > 0 && !cropMode && (() => {
              const loadedVisible = visible.filter(i => i.status === 'done' && i.imageUrl)
              return (
                <div className="bg-[#131315] border-b border-[#2a2a2a] px-4 py-1.5 flex items-center gap-3 shrink-0 flex-wrap">
                  <span className="text-[10px] text-gray-500 uppercase tracking-wide">Select range</span>
                  <div className="flex items-center gap-1.5 text-xs text-gray-400">
                    <span>from</span>
                    <input id="range-from" type="number" min={1} defaultValue={1}
                      className="w-14 bg-[#0f0f11] border border-[#333] rounded text-xs text-gray-200 text-center py-0.5 focus:outline-none focus:border-purple-500" />
                    <span>to</span>
                    <input id="range-to" type="number" min={1} placeholder={String(loadedVisible.length)}
                      className="w-14 bg-[#0f0f11] border border-[#333] rounded text-xs text-gray-200 text-center py-0.5 focus:outline-none focus:border-purple-500" />
                    <span className="text-gray-600">of {loadedVisible.length}</span>
                  </div>
                  <button
                    onClick={() => {
                      const fromInput = document.getElementById('range-from') as HTMLInputElement | null
                      const toInput = document.getElementById('range-to') as HTMLInputElement | null
                      const from = Math.max(1, parseInt(fromInput?.value || '1', 10) || 1)
                      const to = Math.max(from, parseInt(toInput?.value || String(loadedVisible.length), 10) || loadedVisible.length)
                      const slice = loadedVisible.slice(from - 1, to)
                      setGridSelected(prev => {
                        const n = new Set(prev)
                        slice.forEach(i => n.add(i.id))
                        return n
                      })
                      toast.success(`Selected ${slice.length} item${slice.length !== 1 ? 's' : ''} (positions ${from}–${from + slice.length - 1})`)
                    }}
                    className="px-3 py-1 rounded-lg text-xs font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors">
                    Apply
                  </button>
                  <button
                    onClick={() => setGridSelected(new Set())}
                    className="px-3 py-1 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors">
                    Clear all
                  </button>
                  <span className="ml-auto text-[10px] text-gray-600">Currently selected: <span className="text-purple-400 font-semibold">{gridSelected.size}</span></span>
                </div>
              )
            })()}

            {/* Selection bar */}
            {gridSelected.size > 0 && !cropMode && (
              <div className="bg-purple-600/10 border-b border-purple-500/20 px-4 py-1.5 flex items-center gap-3 shrink-0">
                <span className="text-xs text-purple-300">{gridSelected.size} of {counts.loaded} selected</span>
                <div className="flex-1" />
                <button onClick={async () => {
                    const titles = selectedInDisplayOrder().map(i => i.title)
                    if (!titles.length) return
                    try {
                      await navigator.clipboard.writeText(titles.join('\n'))
                      toast.success(`Copied ${titles.length} title${titles.length !== 1 ? 's' : ''}`)
                    } catch {
                      toast.error('Clipboard blocked')
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                  </svg>
                  Copy Titles
                </button>
                <button onClick={async () => {
                    // Bulk-copy the source URL from every selected row — same
                    // ordering as Copy Titles / Download for predictability.
                    const urls = selectedInDisplayOrder().map(i => i.url).filter(Boolean)
                    if (!urls.length) { toast.error('No selected items have a URL'); return }
                    try {
                      await navigator.clipboard.writeText(urls.join('\n'))
                      toast.success(`Copied ${urls.length} URL${urls.length !== 1 ? 's' : ''}`)
                    } catch {
                      toast.error('Clipboard blocked')
                    }
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-cyan-300 hover:bg-[#2a2a2a] transition-colors flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                  </svg>
                  Copy URLs
                </button>
                <button onClick={() => {
                    // Open every selected item on a SINGLE generated HTML page.
                    // Each cell shows the image (weserv-proxied to bypass
                    // hotlink/CORS) wrapped in a link to the source product
                    // page. Beats opening N tabs (popup blocker) and gives
                    // the user a scrollable side-by-side overview.
                    const items = selectedInDisplayOrder().filter(i => i.url)
                    if (!items.length) { toast.error('No selected items have a URL'); return }
                    // Pull the raw image URL out of whichever proxy wrapper is
                    // currently on it, then re-wrap through weserv for the new
                    // page (works around CORS/hotlink restrictions there).
                    const cells = items.map(i => {
                      let raw: string | null = null
                      if (i.imageUrl) {
                        const w = i.imageUrl.match(/^https?:\/\/images\.weserv\.nl\/\?url=(.+)$/)
                        const p = i.imageUrl.match(/^\/api\/proxy-image\?url=(.+)$/)
                        if (w) raw = `https://${decodeURIComponent(w[1])}`
                        else if (p) raw = decodeURIComponent(p[1])
                        else raw = i.imageUrl
                      }
                      const imgSrc = raw && !/^data:image\//i.test(raw)
                        ? `https://images.weserv.nl/?url=${encodeURIComponent(raw.replace(/^https?:\/\//i, ''))}`
                        : raw
                      return { url: i.url, imgSrc, title: i.title }
                    })
                    const esc = (s: string) => s
                      .replace(/&/g, '&amp;')
                      .replace(/</g, '&lt;')
                      .replace(/>/g, '&gt;')
                      .replace(/"/g, '&quot;')
                    const html = `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>Selected products (${cells.length})</title>
<style>
  *{box-sizing:border-box}
  body{margin:0;padding:16px;background:#111;color:#eee;font-family:system-ui,sans-serif}
  h1{font-size:14px;margin:0 0 12px;color:#aaa;font-weight:500}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:12px}
  .cell{display:block;text-decoration:none;color:inherit;background:#1a1a1a;border:1px solid #2a2a2a;border-radius:8px;overflow:hidden;transition:border-color .15s,transform .15s}
  .cell:hover{border-color:#555;transform:translateY(-2px)}
  .cell img{display:block;width:100%;aspect-ratio:1/1;object-fit:cover;background:#222}
  .cell .title{padding:8px 10px;font-size:11px;color:#bbb;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
  .cell .url{padding:0 10px 8px;font-size:10px;color:#666;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;font-family:monospace}
</style></head><body>
<h1>${cells.length} selected product${cells.length !== 1 ? 's' : ''} — click any image to open the source listing</h1>
<div class="grid">
${cells.map(c => `<a class="cell" href="${esc(c.url)}" target="_blank" rel="noopener noreferrer">
  ${c.imgSrc ? `<img src="${esc(c.imgSrc)}" alt="${esc(c.title)}" loading="lazy">` : '<div style="aspect-ratio:1/1;display:flex;align-items:center;justify-content:center;color:#444;font-size:11px">no image</div>'}
  <div class="title">${esc(c.title)}</div>
  <div class="url">${esc(c.url)}</div>
</a>`).join('\n')}
</div></body></html>`
                    const blob = new Blob([html], { type: 'text/html' })
                    const blobUrl = URL.createObjectURL(blob)
                    window.open(blobUrl, '_blank', 'noopener,noreferrer')
                    // Revoke after a short delay so the new tab has time to fetch the document.
                    setTimeout(() => URL.revokeObjectURL(blobUrl), 60000)
                    toast.success(`Opened ${cells.length} item${cells.length !== 1 ? 's' : ''} on one page`)
                  }}
                  className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-emerald-300 hover:bg-[#2a2a2a] transition-colors flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 10h16M4 14h16M4 18h16" />
                  </svg>
                  Open URLs
                </button>
                <button onClick={downloadSelectedGrid}
                  className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-green-600 hover:bg-green-500 text-white transition-colors flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Download {gridSelected.size}
                </button>
                {(crop || Object.keys(itemCrops).length > 0) && (
                  <button onClick={downloadSelectedCropped}
                    title="Download only the cropped area of every selected design (ZIP of PNGs)"
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-blue-600 hover:bg-blue-500 text-white transition-colors flex items-center gap-1.5">
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 3v14h14M3 7h14v14" />
                    </svg>
                    Download Cropped {gridSelected.size}
                  </button>
                )}
                {(() => {
                  // Count selected items that have an extractable PNG so the
                  // button shows an accurate count and disables when zero.
                  const itemsWithPng = gridItems
                    .filter(i => gridSelected.has(i.id))
                    .map(i => ({ item: i, pngUrl: i.designPngUrl ?? designPngFromImageUrl(i.imageUrl) }))
                    .filter((x): x is { item: GridItem; pngUrl: string } => !!x.pngUrl)
                  const pngCount = itemsWithPng.length
                  return (
                    <>
                      <button onClick={downloadSelectedPngs}
                        disabled={pngCount === 0}
                        title={pngCount === 0
                          ? 'None of the selected items have an extractable design PNG'
                          : `Download ${pngCount} transparent design PNG${pngCount !== 1 ? 's' : ''}`}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-cyan-600 hover:bg-cyan-500 text-white transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                        </svg>
                        Download PNGs ({pngCount})
                      </button>
                      <button
                        onClick={async () => {
                          // Hand off PNGs to the Mockups page via sessionStorage.
                          // Storing as base64 data URLs so MockupsEmbed can drop them
                          // straight into its designs[] state without a re-fetch.
                          if (!itemsWithPng.length) return
                          toast.info(`Preparing ${itemsWithPng.length} PNG${itemsWithPng.length !== 1 ? 's' : ''} for Mockups…`)
                          try {
                            type Pending = { name: string; dataUrl: string }
                            const pending: Pending[] = []
                            for (const { item, pngUrl } of itemsWithPng) {
                              try {
                                const res = await fetch(weservUrl(pngUrl))
                                if (!res.ok) continue
                                const blob = await res.blob()
                                // Convert blob → base64 data URL for sessionStorage handoff.
                                const dataUrl = await new Promise<string>((resolve, reject) => {
                                  const r = new FileReader()
                                  r.onload = () => resolve(String(r.result ?? ''))
                                  r.onerror = () => reject(new Error('read failed'))
                                  r.readAsDataURL(blob)
                                })
                                pending.push({ name: item.title.slice(0, 80), dataUrl })
                              } catch { /* skip individual failures */ }
                            }
                            if (!pending.length) { toast.error('Could not fetch any PNGs'); return }
                            sessionStorage.setItem('mockup_pending_designs', JSON.stringify(pending))
                            setStep('mockups')
                            toast.success(`Added ${pending.length} design${pending.length !== 1 ? 's' : ''} to Mockups`)
                          } catch (err) {
                            const msg = err instanceof Error ? err.message : 'Handoff failed'
                            toast.error(msg)
                          }
                        }}
                        disabled={pngCount === 0}
                        title={pngCount === 0
                          ? 'No PNGs available — only Amazon Merch composites can be sent to Mockups'
                          : `Send ${pngCount} design PNG${pngCount !== 1 ? 's' : ''} to the Mockups page`}
                        className="px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-600 hover:bg-teal-500 text-white transition-colors flex items-center gap-1.5 disabled:opacity-40 disabled:cursor-not-allowed">
                        <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
                        </svg>
                        Add to Mockup ({pngCount})
                      </button>
                    </>
                  )
                })()}
                <button onClick={goToTransform}
                  disabled={scraping}
                  className="px-4 py-1.5 rounded-lg text-xs font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors disabled:opacity-40 flex items-center gap-1.5">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7l5 5m0 0l-5 5m5-5H6" />
                  </svg>
                  Continue with {gridSelected.size} image{gridSelected.size !== 1 ? 's' : ''}
                </button>
              </div>
            )}

            {/* ── Keyword Search Panel ── */}
            <div className="bg-[#131315] border-b border-[#2a2a2a] px-4 py-2.5 flex flex-wrap items-center gap-2 shrink-0">
              <svg className="w-4 h-4 text-gray-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 7h.01M7 3h5c.512 0 1.024.195 1.414.586l7 7a2 2 0 010 2.828l-7 7a2 2 0 01-2.828 0l-7-7A1.994 1.994 0 013 12V7a4 4 0 014-4z" />
              </svg>

              {/* Input */}
              <div className="relative flex-1 min-w-[220px] max-w-sm">
                <input
                  type="text"
                  value={keyword}
                  onChange={e => { setKeyword(e.target.value); if (!e.target.value.trim()) setKeywordFilter(false) }}
                  onKeyDown={e => { if (e.key === 'Enter' && keyword.trim()) setKeywordFilter(true) }}
                  placeholder="keyword1, keyword2, keyword3…"
                  className="w-full bg-[#1e1e20] border border-[#333] rounded-lg pl-3 pr-7 py-1.5 text-xs text-gray-200 placeholder-gray-600 focus:outline-none focus:border-yellow-500/60 transition-colors"
                />
                {keyword && (
                  <button onClick={() => { setKeyword(''); setKeywordFilter(false) }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300">
                    <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                    </svg>
                  </button>
                )}
              </div>

              {/* Per-keyword chips */}
              {hasKeywords && kwStats.map(({ kw, matchIds }) => (
                <span key={kw} className="flex items-center gap-1 px-2 py-1 rounded-full bg-[#1e1e20] border border-[#333] text-xs">
                  <span className="text-yellow-300 font-medium">&ldquo;{kw}&rdquo;</span>
                  <span className="text-gray-500">→</span>
                  <span className={`font-bold ${matchIds.size > 0 ? 'text-white' : 'text-gray-600'}`}>{matchIds.size}</span>
                  <span className="text-gray-600">design{matchIds.size !== 1 ? 's' : ''}</span>
                </span>
              ))}

              {/* Total + filter button */}
              {hasKeywords && (
                <>
                  {keywords.length > 1 && (
                    <span className="text-xs text-gray-500 border-l border-[#333] pl-2">
                      <span className="text-white font-semibold">{kwMatchIds.size}</span> total matches
                    </span>
                  )}
                  <button
                    onClick={() => setKeywordFilter(v => !v)}
                    className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                      keywordFilter
                        ? 'bg-yellow-500 text-black hover:bg-yellow-400'
                        : 'bg-[#1e1e20] border border-[#333] text-yellow-400 hover:bg-yellow-500/10'
                    }`}>
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 4a1 1 0 011-1h16a1 1 0 011 1v2a1 1 0 01-.293.707L13 13.414V19a1 1 0 01-.553.894l-4 2A1 1 0 017 21v-7.586L3.293 6.707A1 1 0 013 6V4z" />
                    </svg>
                    {keywordFilter ? 'Clear filter' : `Filter ${kwMatchIds.size} match${kwMatchIds.size !== 1 ? 'es' : ''}`}
                  </button>
                </>
              )}
            </div>

            {/* Grid */}
            <div className="flex-1 p-4 overflow-y-auto" onMouseMove={handleCropMouseMove} onMouseUp={handleCropMouseUp}>
              <div className="grid gap-3" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))' }}>
                {visible.map(item => {
                  // This design's own crop wins over the shared one.
                  const ec = itemCrops[item.id] ?? crop
                  const isCropTarget = cropTargetId === item.id
                  // While a crop is being drawn the card must show the full
                  // image, otherwise the drag maps to the wrong pixels.
                  const drawingHere = cropMode && (cropTargetId ? isCropTarget : true)
                  const cardCropOnly = showCropOnly && !!ec && !drawingHere
                  const overlayCrop = drawingHere ? (liveCrop ?? ec) : ec
                  const canCrop = item.status === 'done' && !!item.imageUrl
                  return (
                    <div key={item.id}
                      onClick={() => !cropMode && item.status === 'done' && item.imageUrl && setGridSelected(prev => {
                        const n = new Set(prev); n.has(item.id) ? n.delete(item.id) : n.add(item.id); return n
                      })}
                      className={`relative bg-[#161618] border rounded-xl overflow-hidden transition-all flex flex-col ${
                        !cropMode && item.status === 'done' && gridSelected.has(item.id)
                          ? 'border-purple-500 ring-1 ring-purple-500/40'
                          : item.status === 'failed' ? 'border-red-500/30'
                          : isCropTarget ? 'border-blue-500 ring-2 ring-blue-500/50'
                          : 'border-[#2a2a2a] hover:border-[#444]'
                      } ${cropMode && cropTargetId && !isCropTarget ? 'opacity-40 cursor-default'
                        : cropMode && item.status === 'done' ? 'cursor-crosshair' : 'cursor-pointer'}`}
                    >
                      {/* Checkbox — only shown when there's an image to select */}
                      {item.status === 'done' && item.imageUrl && !cropMode && (
                        <div className={`absolute top-2 left-2 z-10 w-5 h-5 rounded-md border-2 flex items-center justify-center transition-all ${
                          gridSelected.has(item.id) ? 'bg-purple-600 border-purple-600' : 'border-white/40 bg-black/50'
                        }`}>
                          {gridSelected.has(item.id) && (
                            <svg className="w-3 h-3 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                            </svg>
                          )}
                        </div>
                      )}

                      {/* Posted-time badge — only when the CSV included a time column.
                          Skipped on X items since they already render their own stats stack here. */}
                      {item.postedAgo && !item.xMeta && (
                        <div className="absolute top-2 right-2 z-10 bg-black/70 backdrop-blur-sm text-[10px] text-gray-200 px-1.5 py-0.5 rounded-md flex items-center gap-1">
                          <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                          {item.postedAgo}
                        </div>
                      )}

                      {/* Image */}
                      <div ref={el => { if (el) { (el as HTMLDivElement).onmousedown = (e) => handleCropMouseDown(e as unknown as React.MouseEvent, el as HTMLDivElement, item.id) } }}
                        className="relative aspect-[3/4] bg-[#111] flex items-center justify-center overflow-hidden select-none">
                        {item.status === 'done' && item.imageUrl ? (
                          cardCropOnly && ec ? (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img src={item.imageUrl} alt={item.title} draggable={false}
                              className="w-full h-full object-cover"
                              style={{
                                clipPath: `inset(${ec.y}% ${100 - ec.x - ec.w}% ${100 - ec.y - ec.h}% ${ec.x}%)`,
                                transform: `translate(${50 - (ec.x + ec.w / 2)}%, ${50 - (ec.y + ec.h / 2)}%) scale(${100 / ec.w}, ${100 / ec.h})`,
                                transformOrigin: 'center',
                              }}
                              onError={e => retryImageOnce(e.currentTarget, item.imageUrl!)}
                            />
                          ) : (
                            /* eslint-disable-next-line @next/next/no-img-element */
                            <img src={item.imageUrl} alt={item.title} className="w-full h-full object-cover" draggable={false}
                              onError={e => retryImageOnce(e.currentTarget, item.imageUrl!)}
                            />
                          )
                        ) : item.status === 'done' && item.xMeta && !item.imageUrl ? (
                          /* X tweet with no own/quoted media — clean placeholder, not a failure */
                          <div className="flex flex-col items-center gap-2 px-3 text-center">
                            <div className="w-10 h-10 rounded-full bg-[#1e1e20] border border-[#333] flex items-center justify-center">
                              <svg className="w-4 h-4 text-gray-500" fill="currentColor" viewBox="0 0 24 24">
                                <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                              </svg>
                            </div>
                            <span className="text-[10px] text-gray-600 leading-tight">No preview</span>
                          </div>
                        ) : item.status === 'scraping' || item.status === 'pending' ? (
                          <div className="flex flex-col items-center gap-2">
                            <div className="w-6 h-6 border-2 border-purple-400/30 border-t-purple-400 rounded-full animate-spin" />
                            <span className="text-[10px] text-gray-600">{item.status === 'scraping' ? 'Loading...' : 'Queued'}</span>
                          </div>
                        ) : (
                          <div className="flex flex-col items-center gap-2 px-3 text-center">
                            <svg className="w-6 h-6 text-red-400/60" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z" />
                            </svg>
                            <span className="text-[10px] text-red-400/80 leading-tight">{item.error || 'Failed'}</span>
                          </div>
                        )}
                        {/* Crop overlay — only in full view */}
                        {!cardCropOnly && overlayCrop && item.status === 'done' && (
                          <div className="absolute pointer-events-none z-20" style={{
                            left: `${overlayCrop.x}%`, top: `${overlayCrop.y}%`,
                            width: `${overlayCrop.w}%`, height: `${overlayCrop.h}%`,
                            border: '2px solid #60a5fa', background: 'rgba(96,165,250,0.06)',
                          }}>
                            {[[-1,-1],[1,-1],[-1,1],[1,1]].map(([sx,sy],ci) => (
                              <div key={ci} className="absolute w-2 h-2 bg-blue-400 rounded-sm" style={{
                                left: sx < 0 ? -3 : 'auto', right: sx > 0 ? -3 : 'auto',
                                top: sy < 0 ? -3 : 'auto', bottom: sy > 0 ? -3 : 'auto',
                              }} />
                            ))}
                          </div>
                        )}
                        {/* Crop-only badge */}
                        {cardCropOnly && item.status === 'done' && (
                          <div className={`absolute bottom-1.5 right-1.5 z-10 text-white text-[9px] px-1.5 py-0.5 rounded-md backdrop-blur-sm ${
                            itemCrops[item.id] ? 'bg-amber-600/90' : 'bg-blue-600/80'
                          }`}>
                            {itemCrops[item.id] ? 'own crop' : 'cropped'}
                          </div>
                        )}

                        {/* Crop actions — copy the cropped area, recrop just this
                            design, or drop its own crop and go back to the shared one. */}
                        {canCrop && ec && !cropMode && (
                          <div className="absolute bottom-1.5 left-1.5 z-30 flex items-center gap-1">
                            <button
                              onClick={e => { e.stopPropagation(); copyCroppedImage(item.imageUrl!, ec) }}
                              title="Copy cropped image"
                              className="w-6 h-6 flex items-center justify-center rounded-md bg-black/75 text-white hover:bg-blue-600 backdrop-blur-sm transition-colors">
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                              </svg>
                            </button>
                            <button
                              onClick={e => {
                                e.stopPropagation()
                                setLiveCrop(null); setCropTargetId(item.id); setCropMode(true)
                              }}
                              title="Recrop this design only"
                              className="w-6 h-6 flex items-center justify-center rounded-md bg-black/75 text-white hover:bg-blue-600 backdrop-blur-sm transition-colors">
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 3v14h14M3 7h14v14" />
                              </svg>
                            </button>
                            {itemCrops[item.id] && (
                              <button
                                onClick={e => {
                                  e.stopPropagation()
                                  setItemCrops(prev => { const n = { ...prev }; delete n[item.id]; return n })
                                }}
                                title="Remove this design's own crop (use the shared crop)"
                                className="w-6 h-6 flex items-center justify-center rounded-md bg-black/75 text-amber-300 hover:bg-amber-600 hover:text-white backdrop-blur-sm transition-colors">
                                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a5 5 0 010 10H9M3 10l4-4M3 10l4 4" />
                                </svg>
                              </button>
                            )}
                          </div>
                        )}

                        {/* X stats overlay */}
                        {item.xMeta && item.status === 'done' && (
                          <div className="absolute top-1.5 right-1.5 z-10 flex flex-col gap-1 items-end">
                            {item.xMeta.viewCount != null && (
                              <span className="bg-black/70 backdrop-blur-sm text-white text-[10px] px-1.5 py-0.5 rounded-md flex items-center gap-1">
                                <svg className="w-2.5 h-2.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                                </svg>
                                {compactNum(item.xMeta.viewCount)}
                              </span>
                            )}
                            {item.xMeta.likeCount != null && (
                              <span className="bg-black/70 backdrop-blur-sm text-pink-400 text-[10px] px-1.5 py-0.5 rounded-md flex items-center gap-1">
                                <svg className="w-2.5 h-2.5" fill="currentColor" viewBox="0 0 24 24">
                                  <path d="M12 21.35l-1.45-1.32C5.4 15.36 2 12.28 2 8.5 2 5.42 4.42 3 7.5 3c1.74 0 3.41.81 4.5 2.09C13.09 3.81 14.76 3 16.5 3 19.58 3 22 5.42 22 8.5c0 3.78-3.4 6.86-8.55 11.54L12 21.35z" />
                                </svg>
                                {compactNum(item.xMeta.likeCount)}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Title — shown under the image for both Google and X modes.
                          Two clipboard buttons: title (blue) and product URL (cyan). */}
                      <div className="px-2.5 py-1.5 border-t border-[#2a2a2a] flex items-center gap-1.5">
                        <p className="text-[11px] text-gray-300 truncate flex-1" title={item.title}>{item.title}</p>
                        <button
                          onClick={async e => {
                            e.stopPropagation()
                            try {
                              await navigator.clipboard.writeText(item.title)
                              toast.success('Title copied')
                            } catch {
                              toast.error('Clipboard blocked')
                            }
                          }}
                          title="Copy title"
                          className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-gray-500 hover:text-blue-400 hover:bg-blue-500/10 transition-colors">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                          </svg>
                        </button>
                        {item.url ? (
                          <button
                            onClick={async e => {
                              e.stopPropagation()
                              try {
                                await navigator.clipboard.writeText(item.url)
                                toast.success('URL copied')
                              } catch {
                                toast.error('Clipboard blocked')
                              }
                            }}
                            title="Copy product URL"
                            className="shrink-0 w-5 h-5 flex items-center justify-center rounded text-gray-500 hover:text-cyan-400 hover:bg-cyan-500/10 transition-colors">
                            <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                            </svg>
                          </button>
                        ) : null}
                      </div>

                      {/* Amazon metadata strip — PRICE / BSR / SCORE row + brand line.
                          Shown only when at least one metadata field is present (JSON
                          import path). Keeps the card compact when no data is available. */}
                      {item.amzMeta && (item.amzMeta.price || item.amzMeta.bsr || item.amzMeta.score || item.amzMeta.brand) && (
                        <div className="px-2.5 py-1.5 border-t border-[#2a2a2a] text-[10px] space-y-1">
                          <div className="grid grid-cols-4 gap-1 text-center">
                            <div>
                              <div className="text-gray-600 text-[9px]">PRICE</div>
                              <div className="text-green-400 font-bold">{item.amzMeta.price ?? '—'}</div>
                            </div>
                            <div>
                              <div className="text-gray-600 text-[9px]">BSR</div>
                              <div className="text-orange-400 font-bold">{item.amzMeta.bsr ? `#${compactNum(item.amzMeta.bsr)}` : '—'}</div>
                            </div>
                            <div>
                              <div className="text-gray-600 text-[9px]">★</div>
                              <div className="text-yellow-400 font-bold">{item.amzMeta.ratings ?? '—'}</div>
                            </div>
                            <div>
                              <div className="text-gray-600 text-[9px]">SCORE</div>
                              <div className="text-teal-400 font-bold">{item.amzMeta.score ?? '—'}</div>
                            </div>
                          </div>
                          {item.amzMeta.brand && (
                            <div className="flex items-center gap-1">
                              <svg className="w-2.5 h-2.5 text-blue-400 shrink-0" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2L2 7v10l10 5 10-5V7L12 2zm0 2.236L19.764 8 12 11.764 4.236 8 12 4.236zM4 9.618l7 3.5v7.764l-7-3.5V9.618zm9 11.264v-7.764l7-3.5v7.764l-7 3.5z" /></svg>
                              <p className="text-blue-400 truncate font-medium" title={item.amzMeta.brand}>{item.amzMeta.brand}</p>
                              {item.amzMeta.badge && (
                                <span className="ml-auto shrink-0 text-[8px] font-bold px-1.5 py-0.5 rounded bg-amber-500/15 text-amber-300 uppercase tracking-wide">{item.amzMeta.badge}</span>
                              )}
                            </div>
                          )}
                        </div>
                      )}

                      {/* Action bar — Google product mode */}
                      {!item.xMeta && (() => {
                        // Amazon-sourced items show a different set: direct product link +
                        // "open image" button, no Etsy/TeePublic search noise.
                        const isAmazonProduct = isAmazonProductUrl(item.url)
                        // Live-extract the design PNG from whatever image URL is currently
                        // attached to this item. Falls back to the unwrapped composite URL
                        // (t-shirt mockup) when no PNG pattern is present.
                        const livePngUrl = item.designPngUrl ?? designPngFromImageUrl(item.imageUrl)
                        const directImageUrl = (() => {
                          if (livePngUrl) return livePngUrl
                          if (!item.imageUrl) return null
                          const m = item.imageUrl.match(/^\/api\/proxy-image\?url=(.+)$/)
                          return m ? decodeURIComponent(m[1]) : item.imageUrl
                        })()
                        return (
                        <div className="px-1.5 py-1.5 border-t border-[#2a2a2a] flex items-center justify-center gap-1">
                          {/* Google Images */}
                          <a href={googleImageUrl(item.title)} target="_blank" rel="noopener noreferrer"
                            onClick={e => e.stopPropagation()}
                            title={`Google Images: ${item.title}`}
                            className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-[#2a2a2a] transition-colors">
                            <svg className="w-3.5 h-3.5" viewBox="0 0 24 24" fill="none">
                              <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4"/>
                              <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853"/>
                              <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05"/>
                              <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335"/>
                            </svg>
                          </a>

                          {/* Etsy search — hidden for Amazon-imported items */}
                          {!isAmazonProduct && (
                            <a href={etsySearchUrl(item.title)} target="_blank" rel="noopener noreferrer"
                              onClick={e => e.stopPropagation()}
                              title={`Etsy: ${item.title}`}
                              className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-orange-500/10 transition-colors">
                              <span className="font-black text-[11px] leading-none text-orange-500" style={{ fontFamily: 'Georgia, serif', fontStyle: 'italic' }}>E</span>
                            </a>
                          )}

                          {/* Amazon — direct product link for /dp/ rows, otherwise a search.
                              Uses window.open instead of <a href> so the new tab opens
                              reliably even when the click is wrapped in stopPropagation. */}
                          <button
                            onClick={e => {
                              e.stopPropagation()
                              window.open(isAmazonProduct ? item.url : amazonSearchUrl(item.title), '_blank', 'noopener,noreferrer')
                            }}
                            title={isAmazonProduct ? `Open on Amazon: ${item.title}` : `Amazon: ${item.title} shirt`}
                            className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-yellow-500/10 transition-colors">
                            <span className="font-black text-[12px] leading-none text-yellow-500">a</span>
                          </button>

                          {/* Open design PNG (or current image when no composite is
                              available). Shown on every Amazon card with an image so
                              the user always has one-click access. */}
                          {isAmazonProduct && directImageUrl && (
                            <button
                              onClick={e => {
                                e.stopPropagation()
                                window.open(livePngUrl ?? directImageUrl, '_blank', 'noopener,noreferrer')
                              }}
                              title={livePngUrl
                                ? `Open design PNG: ${livePngUrl}`
                                : 'Open product image (no transparent PNG available for this product)'}
                              className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors ${
                                livePngUrl ? 'hover:bg-cyan-500/10' : 'hover:bg-gray-500/10'
                              }`}>
                              <svg className={`w-3.5 h-3.5 ${livePngUrl ? 'text-cyan-400' : 'text-gray-500'}`}
                                fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                              </svg>
                            </button>
                          )}

                          {/* TeePublic search — hidden for Amazon-imported items */}
                          {!isAmazonProduct && (
                            <a href={teepublicSearchUrl(item.title)} target="_blank" rel="noopener noreferrer"
                              onClick={e => e.stopPropagation()}
                              title={`TeePublic: ${item.title}`}
                              className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-emerald-500/10 transition-colors">
                              <span className="font-black text-[11px] leading-none text-emerald-500" style={{ fontFamily: 'Arial Black, sans-serif' }}>T</span>
                            </a>
                          )}

                          {/* Open source product page — the actual URL from the
                              Excel (item.url). Goes straight to the listing on
                              the source site so the user can inspect the real
                              product. */}
                          {item.url && (
                            <a href={item.url} target="_blank" rel="noopener noreferrer"
                              onClick={e => e.stopPropagation()}
                              title={`Open product page: ${item.url}`}
                              className="w-6 h-6 flex items-center justify-center rounded-md hover:bg-cyan-500/10 text-gray-500 hover:text-cyan-400 transition-colors">
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                              </svg>
                            </a>
                          )}

                          {/* AI explain */}
                          <button
                            onClick={e => { e.stopPropagation(); handleAiExplain(item.id, item.title) }}
                            title={`AI: explain "${item.title}"`}
                            className={`w-6 h-6 flex items-center justify-center rounded-md transition-colors ${
                              aiExplain?.id === item.id && aiExplain.loading
                                ? 'bg-purple-500/20 text-purple-400'
                                : 'hover:bg-purple-500/10 text-gray-500 hover:text-purple-400'
                            }`}>
                            {aiExplain?.id === item.id && aiExplain.loading ? (
                              <div className="w-3 h-3 border-2 border-purple-400/30 border-t-purple-400 rounded-full animate-spin" />
                            ) : (
                              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                              </svg>
                            )}
                          </button>
                        </div>
                        )
                      })()}

                      {/* Action bar — Twitter / X mode */}
                      {item.xMeta && (
                        <div className="px-2 py-2 border-t border-[#2a2a2a] flex flex-col gap-1.5 text-[10px]">
                          {item.xMeta.creationTime && (
                            <p className="text-gray-500 truncate" title={item.xMeta.creationTime}>{item.xMeta.creationTime}</p>
                          )}
                          {item.xMeta.externalUrl && (
                            <a href={item.xMeta.externalUrl} target="_blank" rel="noopener noreferrer"
                              onClick={e => e.stopPropagation()}
                              className="text-sky-400 hover:text-sky-300 truncate flex items-center gap-1"
                              title={item.xMeta.externalUrl}>
                              <svg className="w-2.5 h-2.5 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                              </svg>
                              <span className="truncate">{shortHost(item.xMeta.externalUrl)}</span>
                            </a>
                          )}
                          <a href={item.url} target="_blank" rel="noopener noreferrer"
                            onClick={e => e.stopPropagation()}
                            className="mt-0.5 inline-flex items-center justify-center gap-1.5 bg-[#1e1e20] hover:bg-[#2a2a2a] border border-[#333] text-gray-200 rounded-md px-2 py-1 text-[10px] font-medium transition-colors">
                            <svg className="w-2.5 h-2.5" fill="currentColor" viewBox="0 0 24 24">
                              <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
                            </svg>
                            View tweet
                          </a>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>

            {/* Duplicates modal */}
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
                    {dupes.length > 0 ? `${dupes.reduce((s,d) => s+d.count, 0)} duplicates across ${dupes.length} titles` : 'All titles are unique'}
                  </div>
                </div>
              </div>
            )}

            {/* AI Explain popup */}
            {aiExplain && !aiExplain.loading && (
              <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4" onClick={() => setAiExplain(null)}>
                <div className="bg-[#1a1a1a] border border-[#2a2a2a] rounded-2xl w-full max-w-md" onClick={e => e.stopPropagation()}>
                  <div className="flex items-center justify-between px-5 py-3 border-b border-[#2a2a2a]">
                    <div className="flex items-center gap-2 min-w-0">
                      <svg className="w-4 h-4 text-purple-400 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
                      </svg>
                      <h2 className="text-sm font-semibold text-white truncate">{aiExplain.title}</h2>
                    </div>
                    <button onClick={() => setAiExplain(null)} className="text-gray-500 hover:text-white text-lg shrink-0 ml-2">&times;</button>
                  </div>
                  <div className="px-5 py-4">
                    <p className="text-sm text-gray-300 leading-relaxed whitespace-pre-wrap">{aiExplain.text}</p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )
      })()}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 3: AI TRANSFORM
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'transform' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* ── Configuration form: always shown when not currently transforming ── */}
          {!transforming && (
            <div className="flex-1 flex items-center justify-center px-5 py-10">
              <div className="w-full max-w-2xl space-y-6">
                <div className="text-center space-y-1">
                  <h2 className="text-xl font-bold text-white">AI Transform</h2>
                  <p className="text-sm text-gray-500">Crop &rarr; regenerate with kie.ai</p>
                </div>

                {/* Model + aspect ratio + (conditional) resolution */}
                {(() => {
                  const currentModel = KIE_TRANSFORM_MODELS.find(m => m.id === transformModel)
                  const showResolution = (currentModel?.resolutions?.length ?? 0) > 0
                  return (
                    <div className={`grid grid-cols-1 gap-3 ${showResolution ? 'sm:grid-cols-[1fr,auto,auto]' : 'sm:grid-cols-[1fr,auto]'}`}>
                      <div>
                        <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide mb-1.5 block">Model</label>
                        <select
                          value={transformModel}
                          onChange={e => setTransformModel(e.target.value)}
                          className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-4 py-2.5 text-sm text-gray-200 focus:outline-none focus:border-purple-500 transition-colors"
                        >
                          {KIE_TRANSFORM_MODELS.map(m => (
                            <option key={m.id} value={m.id}>
                              {m.label}{!m.supportsImage ? '  (text→image)' : ''}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide mb-1.5 block">Aspect</label>
                        <select
                          value={transformAspectRatio}
                          onChange={e => setTransformAspectRatio(e.target.value)}
                          className="bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 focus:outline-none focus:border-purple-500 transition-colors"
                        >
                          {KIE_ASPECT_RATIOS.map(a => <option key={a} value={a}>{a}</option>)}
                        </select>
                      </div>
                      {showResolution && (
                        <div>
                          <label className="text-[10px] font-semibold text-gray-500 uppercase tracking-wide mb-1.5 block">Resolution</label>
                          <select
                            value={currentModel!.resolutions!.includes(transformResolution) ? transformResolution : currentModel!.resolutions![0]}
                            onChange={e => setTransformResolution(e.target.value)}
                            className="bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 focus:outline-none focus:border-purple-500 transition-colors"
                          >
                            {currentModel!.resolutions!.map(r => <option key={r} value={r}>{r}</option>)}
                          </select>
                        </div>
                      )}
                    </div>
                  )
                })()}

                {/* Transparent background toggle */}
                <label className="flex items-center gap-2.5 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={transformTransparent}
                    onChange={e => setTransformTransparent(e.target.checked)}
                    className="w-4 h-4 rounded border-[#444] bg-[#0f0f0f] text-purple-500 focus:ring-purple-500 focus:ring-offset-0"
                  />
                  <span className="text-sm text-gray-300">Transparent background (PNG)</span>
                  <span className="text-[10px] text-gray-600">— appended to your prompt</span>
                </label>

                {/* Prompt */}
                <textarea
                  value={prompt}
                  onChange={e => setPrompt(e.target.value)}
                  placeholder={"Describe what you want...\ne.g. \"extract just the graphic design, remove shirt and background\"\nor leave blank to auto-extract design"}
                  rows={4}
                  className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-4 py-3 text-sm text-gray-200 placeholder-gray-600 resize-none focus:outline-none focus:border-purple-500 transition-colors"
                />

                {/* Image selection */}
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-gray-500">{transformSelected.size} of {transformImages.length} selected</span>
                    <button
                      onClick={transformSelected.size === transformImages.length
                        ? () => setTransformSelected(new Set())
                        : () => setTransformSelected(new Set(transformImages.map(i => i.id)))}
                      className="text-xs text-purple-400 hover:text-purple-300"
                    >
                      {transformSelected.size === transformImages.length ? 'Deselect all' : 'Select all'}
                    </button>
                  </div>
                  <div className="grid grid-cols-5 sm:grid-cols-6 md:grid-cols-8 gap-2 max-h-56 overflow-y-auto pr-1">
                    {transformImages.map(img => (
                      <button key={img.id}
                        onClick={() => setTransformSelected(prev => {
                          const n = new Set(prev); n.has(img.id) ? n.delete(img.id) : n.add(img.id); return n
                        })}
                        className={`relative aspect-square rounded-lg overflow-hidden transition-all ${
                          transformSelected.has(img.id) ? 'ring-2 ring-purple-500' : 'opacity-40 hover:opacity-70'
                        }`}>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={img.url} alt={img.label} draggable={false}
                          className="w-full h-full object-cover"
                          style={(() => {
                            const c = itemCrops[img.id] ?? crop
                            return c ? {
                              transformOrigin: `${c.x + c.w / 2}% ${c.y + c.h / 2}%`,
                              transform: `scale(${100 / c.w}, ${100 / c.h})`,
                            } : {}
                          })()}
                        />
                      </button>
                    ))}
                  </div>
                </div>

                {/* Transform button */}
                <button onClick={handleTransform}
                  disabled={transforming || transformSelected.size === 0}
                  className="w-full py-3 rounded-xl text-sm font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 3v4M3 5h4M6 17v4m-2-2h4m5-16l2.286 6.857L21 12l-5.714 2.143L13 21l-2.286-6.857L5 12l5.714-2.143L13 3z" />
                  </svg>
                  Transform {transformSelected.size} Image{transformSelected.size !== 1 ? 's' : ''}
                </button>
              </div>
            </div>
          )}

          {/* ── During transform: progress ── */}
          {transforming && (
            <div className="flex-1 flex items-center justify-center px-5 py-10">
              <div className="w-full max-w-md space-y-6 text-center">
                <div className="w-16 h-16 mx-auto rounded-2xl bg-purple-500/20 flex items-center justify-center">
                  <div className="w-8 h-8 border-3 border-purple-400/30 border-t-purple-400 rounded-full animate-spin" />
                </div>
                <div>
                  <p className="text-lg font-semibold text-white">Transforming&hellip;</p>
                  <p className="text-sm text-gray-500 mt-1">{transformProgress.done} / {transformProgress.total}</p>
                </div>
                <div className="w-full bg-[#2a2a2a] rounded-full h-2">
                  <div className="bg-purple-500 h-2 rounded-full transition-all"
                    style={{ width: `${transformProgress.total > 0 ? (transformProgress.done / transformProgress.total) * 100 : 0}%` }} />
                </div>
                {transformProgress.current && <p className="text-xs text-gray-500 truncate">{transformProgress.current}</p>}
              </div>
            </div>
          )}

          {/* Banner: when results already exist, surface a one-click link to the Results page */}
          {results.length > 0 && !transforming && (
            <div className="px-5 pb-5 -mt-2 flex justify-center">
              <button onClick={() => setStep('results')}
                className="flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-medium bg-purple-500/10 border border-purple-500/40 text-purple-300 hover:bg-purple-500/20 transition-colors">
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14-4H5m14 8H5m14 4H5" />
                </svg>
                {results.length} result{results.length !== 1 ? 's' : ''} ready — view them
              </button>
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 3b: RESULTS — gallery of every transformed design
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'results' && (
        <div className="flex-1 flex flex-col overflow-hidden">
          {/* Toolbar */}
          <div className="bg-[#131315] border-b border-[#2a2a2a] px-5 py-2.5 flex items-center gap-3">
            <span className="text-sm text-gray-400">
              {results.length} result{results.length !== 1 ? 's' : ''}
            </span>
            <div className="flex-1" />
            <button onClick={() => setStep('transform')}
              className="text-xs text-gray-400 hover:text-white px-3 py-1.5 rounded-lg hover:bg-[#2a2a2a] transition-colors">
              &larr; Back to Transform
            </button>
            <button onClick={() => {
                if (!results.length) return
                if (confirm(`Clear all ${results.length} result${results.length !== 1 ? 's' : ''}? This cannot be undone.`)) {
                  results.forEach(r => { try { URL.revokeObjectURL(r.afterUrl); URL.revokeObjectURL(r.beforeUrl) } catch {} })
                  setResults([])
                  setCompareId(null)
                  setStudioSelectedId(null)
                  toast.success('Results cleared')
                }
              }}
              disabled={!results.length}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-red-500/10 border border-red-500/40 text-red-300 hover:bg-red-500/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
              </svg>
              Clear All
            </button>
            <button onClick={async () => {
                if (!results.length) return
                const text = results.map(r => r.label).join('\n')
                try {
                  await navigator.clipboard.writeText(text)
                  toast.success(`Copied ${results.length} title${results.length !== 1 ? 's' : ''}`)
                } catch {
                  toast.error('Clipboard blocked — copy not allowed')
                }
              }}
              disabled={!results.length}
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
              </svg>
              Copy All Titles
            </button>
            <button onClick={downloadAll}
              disabled={!results.length}
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-green-600 hover:bg-green-500 text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
              </svg>
              Download All ({results.length})
            </button>
            <button onClick={sendAllToCanva}
              disabled={!results.length || canvaUploading.size > 0}
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-[#7C3AED] hover:bg-[#6D28D9] text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
              {canvaUploading.size > 0 ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  Uploading…
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z" />
                  </svg>
                  Send All to Canva
                </>
              )}
            </button>
            <a href="https://www.canva.com/folder/uploads" target="_blank" rel="noopener noreferrer"
              title="Open Canva Uploads folder in a new tab"
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
              </svg>
              Open Canva
            </a>
            <button
              onClick={async () => {
                if (!confirm('Reconnect Canva? You will be asked to authorize again — pick the correct workspace (Personal vs Team) on the next screen.')) return
                await fetch('/api/canva/disconnect', { method: 'POST' })
                try {
                  await authorizeCanvaInPopup()
                  toast.success('Reconnected — try uploading again')
                } catch (err) {
                  const msg = err instanceof Error ? err.message : 'Reconnect failed'
                  toast.error(msg)
                }
              }}
              title="Disconnect and reauthorize Canva — use this to switch between personal and team workspace"
              className="px-3 py-1.5 rounded-lg text-xs font-medium bg-[#1e1e20] border border-[#333] text-gray-300 hover:bg-[#2a2a2a] transition-colors flex items-center gap-1.5">
              <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
              Reconnect Canva
            </button>
            <button onClick={() => { if (!studioSelectedId && results.length) setStudioSelectedId(results[0].id); setStep('studio') }}
              disabled={!results.length}
              className="px-5 py-2 rounded-xl text-sm font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed">
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 4a2 2 0 114 0v1a1 1 0 001 1h3a1 1 0 011 1v3a1 1 0 01-1 1h-1a2 2 0 100 4h1a1 1 0 011 1v3a1 1 0 01-1 1h-3a1 1 0 01-1-1v-1a2 2 0 10-4 0v1a1 1 0 01-1 1H7a1 1 0 01-1-1v-3a1 1 0 00-1-1H4a2 2 0 110-4h1a1 1 0 001-1V7a1 1 0 011-1h3a1 1 0 001-1V4z" />
              </svg>
              Open in Studio &rarr;
            </button>
          </div>

          {/* Empty state vs results grid */}
          {results.length === 0 ? (
            <div className="flex-1 flex items-center justify-center px-5 py-10">
              <div className="text-center space-y-2">
                <div className="w-12 h-12 mx-auto rounded-xl bg-[#1e1e20] border border-[#333] flex items-center justify-center">
                  <svg className="w-6 h-6 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                  </svg>
                </div>
                <p className="text-sm text-gray-400">No results yet</p>
                <button onClick={() => setStep('transform')}
                  className="text-xs text-purple-400 hover:text-purple-300">
                  &larr; Go to Transform
                </button>
              </div>
            </div>
          ) : (
            <div className="flex-1 p-5 overflow-y-auto">
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
                {results.map(r => (
                  <div key={r.id}
                    className="bg-[#161618] border border-[#2a2a2a] rounded-xl overflow-hidden hover:border-purple-500/50 transition-all group">
                    <div className="relative aspect-square cursor-pointer"
                      onClick={() => { setStudioSelectedId(r.id); setStep('studio') }}
                      style={{ backgroundImage: 'repeating-conic-gradient(#1a1a1a 0% 25%, #222 0% 50%)', backgroundSize: '16px 16px' }}>
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img src={r.afterUrl} alt={r.label} className="w-full h-full object-contain" />
                      <div className="absolute inset-0 bg-purple-600/0 group-hover:bg-purple-600/10 transition-colors flex items-center justify-center">
                        <span className="opacity-0 group-hover:opacity-100 text-xs font-medium text-white bg-black/60 px-3 py-1.5 rounded-lg transition-opacity">
                          Open in Studio
                        </span>
                      </div>
                    </div>
                    <div className="px-3 py-2 border-t border-[#2a2a2a] flex items-center justify-between gap-1">
                      <p className="text-xs text-gray-400 truncate flex-1">{r.label}</p>
                      <button onClick={async (e) => {
                          e.stopPropagation()
                          try {
                            await navigator.clipboard.writeText(r.label)
                            toast.success('Title copied')
                          } catch {
                            toast.error('Clipboard blocked')
                          }
                        }}
                        title="Copy title"
                        className="text-[10px] text-blue-400 hover:text-blue-300 px-1.5 py-0.5 rounded hover:bg-blue-500/10 shrink-0 flex items-center">
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                        </svg>
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); setCompareId(r.id) }}
                        title="Compare before / after"
                        className="text-[10px] text-purple-400 hover:text-purple-300 px-2 py-0.5 rounded hover:bg-purple-500/10 shrink-0">
                        Compare
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); downloadOne(r) }}
                        title="Download this PNG"
                        className="text-[10px] text-green-400 hover:text-green-300 px-1.5 py-0.5 rounded hover:bg-green-500/10 shrink-0 flex items-center">
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                      </button>
                      <button onClick={(e) => { e.stopPropagation(); sendOneToCanva(r) }}
                        disabled={canvaUploading.has(r.id)}
                        title="Send to Canva Uploads"
                        className="text-[10px] text-[#A78BFA] hover:text-[#C4B5FD] px-1.5 py-0.5 rounded hover:bg-[#7C3AED]/10 shrink-0 flex items-center disabled:opacity-50">
                        {canvaUploading.has(r.id) ? (
                          <div className="w-3 h-3 border-2 border-[#A78BFA]/30 border-t-[#A78BFA] rounded-full animate-spin" />
                        ) : (
                          <svg className="w-3 h-3" fill="currentColor" viewBox="0 0 24 24">
                            <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm-1 17.93c-3.95-.49-7-3.85-7-7.93 0-.62.08-1.21.21-1.79L9 15v1c0 1.1.9 2 2 2v1.93zm6.9-2.54c-.26-.81-1-1.39-1.9-1.39h-1v-3c0-.55-.45-1-1-1H8v-2h2c.55 0 1-.45 1-1V7h2c1.1 0 2-.9 2-2v-.41c2.93 1.19 5 4.06 5 7.41 0 2.08-.8 3.97-2.1 5.39z" />
                          </svg>
                        )}
                      </button>
                      {r.canvaAssetId && (
                        <button onClick={(e) => { e.stopPropagation(); verifyCanvaAsset(r) }}
                          title={`Verify on Canva (asset ${r.canvaAssetId})`}
                          className="text-[10px] text-yellow-400 hover:text-yellow-300 px-1.5 py-0.5 rounded hover:bg-yellow-500/10 shrink-0 flex items-center">
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                          </svg>
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 4: STUDIO
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'studio' && (
        <div className="flex-1 flex overflow-hidden">
          {/* ── Left + Center: Remove Background module ── */}
          <StudioTools
            asset={studioAsset}
            onAssetUpdate={(updated) => {
              setResults(prev => prev.map(r => r.id === updated.id
                ? { ...r, afterUrl: updated.afterUrl, blob: updated.blob }
                : r
              ))
            }}
          />

          {/* ── Right: results strip ── */}
          <div className="w-56 bg-[#161618] border-l border-[#2a2a2a] flex flex-col shrink-0">
            <div className="px-3 py-2.5 border-b border-[#2a2a2a] flex items-center justify-between">
              <span className="text-xs font-medium text-gray-400 uppercase tracking-wide">Results</span>
              <button onClick={() => setStep('transform')}
                className="text-[10px] text-purple-400 hover:text-purple-300">
                &larr; Back
              </button>
            </div>
            <div className="flex-1 p-2 overflow-y-auto space-y-2">
              {results.map(r => (
                <button key={r.id}
                  onClick={() => setStudioSelectedId(r.id)}
                  className={`w-full rounded-xl overflow-hidden border-2 transition-all ${
                    studioSelectedId === r.id ? 'border-purple-500 ring-1 ring-purple-500/30' : 'border-[#2a2a2a] hover:border-[#444]'
                  }`}>
                  <div className="aspect-square"
                    style={{ backgroundImage: 'repeating-conic-gradient(#1a1a1a 0% 25%, #222 0% 50%)', backgroundSize: '12px 12px' }}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={r.afterUrl} alt={r.label} className="w-full h-full object-contain" />
                  </div>
                  <div className="px-2 py-1.5 border-t border-[#2a2a2a] bg-[#131315]">
                    <p className="text-[10px] text-gray-400 truncate">{r.label}</p>
                  </div>
                </button>
              ))}
              {results.length === 0 && (
                <div className="flex items-center justify-center h-32">
                  <p className="text-xs text-gray-600 text-center px-3">No results yet. Go back to transform images first.</p>
                </div>
              )}
            </div>
            {/* Action buttons */}
            <div className="p-2 border-t border-[#2a2a2a] space-y-1.5">
              {studioAsset && (
                <button onClick={() => downloadOne(studioAsset)}
                  className="w-full py-2 rounded-lg text-xs font-semibold bg-green-600 hover:bg-green-500 text-white transition-colors flex items-center justify-center gap-1.5">
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                  </svg>
                  Download
                </button>
              )}
              {results.length > 1 && (
                <button onClick={downloadAll}
                  className="w-full py-2 rounded-lg text-xs text-gray-400 hover:text-white border border-[#333] hover:bg-[#2a2a2a] transition-colors">
                  Download All (ZIP)
                </button>
              )}
              <button onClick={() => { unlock('seo'); setStep('seo') }}
                className="w-full py-2 rounded-lg text-xs font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors">
                SEO &amp; Listing &rarr;
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 5: MOCKUPS
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'mockups' && <MockupsEmbed onExportDone={() => setStep('seo')} />}

      {/* ══════════════════════════════════════════════════════════════════════
          STEP 6: SEO & LISTING
      ══════════════════════════════════════════════════════════════════════ */}
      {step === 'seo' && <SeoListingEmbed />}

      {/* ══════════════════════════════════════════════════════════════════════
          COMPARE MODAL
      ══════════════════════════════════════════════════════════════════════ */}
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
