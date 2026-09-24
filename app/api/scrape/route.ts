import { NextRequest, NextResponse } from 'next/server'

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

const GOOGLEBOT_UA =
  'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)'

function absolute(src: string, base: string): string {
  try {
    return new URL(src, base).href
  } catch {
    return src
  }
}

// Amazon's og:image often falls back to the Amazon Fresh promo banner when
// their bot detection blocks the request. Anchor extraction to the specific
// <img id="landingImage"> tag so we only ever return the main product photo —
// never a sidebar recommendation, "amazon" header logo, Echo Dot upsell, etc.
// If that tag isn't on the page (CAPTCHA / redirect / dead listing), we return
// null instead of grabbing the wrong image.
function extractAmazonProductImage(html: string): string | null {
  // Locate the actual landingImage <img> tag, then pull from its attributes only.
  const landingTag = html.match(/<img[^>]*id=["']landingImage["'][^>]*>/i)
  if (landingTag) {
    const tag = landingTag[0]
    // Collect every candidate URL on this tag, then prefer ones that carry the
    // `_CLa…` composite info so the design-PNG extraction trick can run on them.
    const candidates: string[] = []

    // data-a-dynamic-image: JSON map of url → [w,h] (Merch composites land here).
    const dyn = tag.match(/data-a-dynamic-image=["']({[^"']+})["']/i)
    if (dyn && dyn[1]) {
      const blob = dyn[1].replace(/&quot;/g, '"')
      for (const m of blob.matchAll(/(https?:\/\/[^"\\]+\.(?:jpg|jpeg|png|webp))/gi)) {
        candidates.push(m[1])
      }
    }
    // data-old-hires: biggest variant, usually non-composite high-res.
    const hires = tag.match(/data-old-hires=["']([^"']+)["']/i)
    if (hires && hires[1]) candidates.push(hires[1])
    // src attribute as a last fallback.
    const src = tag.match(/\ssrc=["']([^"']+)["']/i)
    if (src && src[1] && /\.amazon\.com\/images\//i.test(src[1])) candidates.push(src[1])

    // Composite first — lets the client-side design PNG extractor work.
    const composite = candidates.find(u => /_CLa(?:%7C|\|)/i.test(u))
    if (composite) return composite
    if (candidates.length) return candidates[0]
  }

  // Merch on Demand layout — imageGalleryData inline JSON blob. Walk every
  // entry and prefer one with a `_CLa` composite over a plain high-res URL.
  const galleryMatches = [...html.matchAll(/"hiRes":"(https?:\\?\/\\?\/[^"]+)"/gi)]
  const galleryUrls = galleryMatches
    .map(m => m[1].replace(/\\u002F/g, '/').replace(/\\\//g, '/'))
    .filter(u => /\.amazon\.com\/images\//i.test(u))
  const galleryComposite = galleryUrls.find(u => /_CLa(?:%7C|\|)/i.test(u))
  if (galleryComposite) return galleryComposite
  if (galleryUrls.length) return galleryUrls[0]

  return null
}

function extractImage(html: string, pageUrl: string): string | null {
  // Amazon-specific extraction first when the page is a /dp/ listing — anchors
  // to the actual landingImage tag so we don't grab a sidebar Echo Dot, Fresh
  // banner, or "amazon.com" header logo. If that returns null we fall through
  // to the generic selectors below so the card still shows *something*.
  if (/^https?:\/\/(?:www\.)?amazon\.[a-z.]+\/(?:[^/?#]+\/)*dp\/[A-Z0-9]+/i.test(pageUrl)) {
    const amazonImg = extractAmazonProductImage(html)
    if (amazonImg) return absolute(amazonImg, pageUrl)
  }

  // og:image (most reliable for non-Amazon sites)
  let m =
    html.match(/<meta[^>]*property=["']og:image["'][^>]*content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*property=["']og:image["']/i)
  if (m) return absolute(m[1], pageUrl)

  // twitter:image
  m =
    html.match(/<meta[^>]*name=["']twitter:image["'][^>]*content=["']([^"']+)["']/i) ??
    html.match(/<meta[^>]*content=["']([^"']+)["'][^>]*name=["']twitter:image["']/i)
  if (m) return absolute(m[1], pageUrl)

  // link rel="image_src"
  m = html.match(/<link[^>]*rel=["']image_src["'][^>]*href=["']([^"']+)["']/i)
  if (m) return absolute(m[1], pageUrl)

  // JSON-LD structured data (common in Etsy, Amazon, Shopify, etc.)
  const jsonLdBlocks = [...html.matchAll(/<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)]
  for (const block of jsonLdBlocks) {
    try {
      const data = JSON.parse(block[1])
      const items = Array.isArray(data) ? data : [data]
      for (const item of items) {
        const img = item.image ?? item.thumbnailUrl
        if (typeof img === 'string') return absolute(img, pageUrl)
        if (Array.isArray(img) && typeof img[0] === 'string') return absolute(img[0], pageUrl)
        if (img?.url) return absolute(img.url, pageUrl)
        if (img?.contentUrl) return absolute(img.contentUrl, pageUrl)
      }
    } catch { /* ignore bad JSON */ }
  }

  // <img> with src attribute
  const imgs = [...html.matchAll(/<img[^>]*src=["']([^"']+)["'][^>]*/gi)]
  for (const im of imgs) {
    const src = im[1]
    if (/\.(jpg|jpeg|png|webp)/i.test(src) && !/logo|icon|sprite|avatar|banner|pixel|tracking/i.test(src)) {
      return absolute(src, pageUrl)
    }
  }

  // <img> with data-src / data-lazy-src (lazy-loaded images)
  const lazyImgs = [...html.matchAll(/<img[^>]*data-(?:src|lazy-src|original)=["']([^"']+)["'][^>]*/gi)]
  for (const im of lazyImgs) {
    const src = im[1]
    if (/\.(jpg|jpeg|png|webp)/i.test(src) && !/logo|icon|sprite|avatar|banner/i.test(src)) {
      return absolute(src, pageUrl)
    }
  }

  // srcset fallback — grab the largest image from any srcset
  const srcsets = [...html.matchAll(/srcset=["']([^"']+)["']/gi)]
  for (const ss of srcsets) {
    const parts = ss[1].split(',').map(s => s.trim().split(/\s+/))
    // Sort by descriptor (largest first)
    parts.sort((a, b) => {
      const aw = parseInt(a[1] || '0')
      const bw = parseInt(b[1] || '0')
      return bw - aw
    })
    const best = parts[0]?.[0]
    if (best && /\.(jpg|jpeg|png|webp)/i.test(best) && !/logo|icon|sprite/i.test(best)) {
      return absolute(best, pageUrl)
    }
  }

  return null
}

// ─── Google URL helpers ─────────────────────────────────────────────────────

/** Extract image URL directly from Google URLs (imgres, shopping, etc.) */
function extractFromGoogleUrl(url: string): string | null {
  try {
    const u = new URL(url)
    const host = u.hostname

    if (!host.includes('google.')) return null

    // Google Images: /imgres?imgurl=ENCODED_URL
    if (u.pathname === '/imgres') {
      const imgurl = u.searchParams.get('imgurl')
      if (imgurl) return imgurl
    }

    // Google Shopping redirect: /url?url=... or /url?q=...
    if (u.pathname === '/url') {
      return u.searchParams.get('url') ?? u.searchParams.get('q') ?? null
    }

    // Google AMP cache or any other param with a full image URL
    for (const val of u.searchParams.values()) {
      if (/^https?:\/\/.+\.(jpg|jpeg|png|webp)/i.test(val)) return val
    }

    return null
  } catch {
    return null
  }
}

/** If the URL is a Google redirect (shopping, search), resolve the real destination */
function resolveGoogleRedirect(url: string): string | null {
  try {
    const u = new URL(url)
    if (!u.hostname.includes('google.')) return null
    // /url?q=https://example.com/product
    if (u.pathname === '/url') {
      return u.searchParams.get('q') ?? u.searchParams.get('url') ?? null
    }
    // /imgres?imgrefurl=https://example.com/product
    if (u.pathname === '/imgres') {
      return u.searchParams.get('imgrefurl') ?? null
    }
    return null
  } catch {
    return null
  }
}

// ─── Cloudflare / WAF block detection ───────────────────────────────────────

// Detect the standard Cloudflare interstitial / challenge page. We bail out
// with a clear error instead of falling back to image search (which would
// return the wrong product's image).
function looksLikeCloudflareChallenge(html: string): boolean {
  // Short challenge pages contain very recognisable markers.
  if (html.length < 20000 && /Just a moment|Checking your browser|cf-browser-verification|challenge-platform|cf_chl_|__cf_chl_|Attention Required.*Cloudflare/i.test(html)) {
    return true
  }
  return /<title>\s*Just a moment\.?\.?\.?\s*<\/title>/i.test(html)
}

// HTTP status codes typically returned by Cloudflare / Akamai / generic WAFs
// when they outright reject the request rather than challenging it.
function isWafBlockStatus(status: number): boolean {
  return status === 403 || status === 503 || status === 429
}

// ─── Route handler ──────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  try {
    const { url } = await req.json()
    if (!url || typeof url !== 'string') {
      return NextResponse.json({ error: 'Missing url' }, { status: 400 })
    }

    // 0️⃣ If the URL itself is already a direct image URL, return it as-is
    if (/\.(jpg|jpeg|png|webp|gif)(\?.*)?$/i.test(new URL(url).pathname)) {
      return NextResponse.json({ imageUrl: url })
    }

    // 1️⃣ Try to extract image directly from Google URL params
    const googleImage = extractFromGoogleUrl(url)
    if (googleImage) {
      return NextResponse.json({ imageUrl: googleImage })
    }

    // 2️⃣ If Google redirect, resolve to the real product page URL
    const realUrl = resolveGoogleRedirect(url) ?? url

    // 3️⃣ Fetch the page — try normal UA first, fall back to Googlebot for SPAs.
    // Catch timeouts/network errors per attempt so a hang on UA1 doesn't kill UA2.
    let imageUrl: string | null = null
    let lastHttpStatus: number | null = null

    // Mimic real Chrome navigation as closely as possible — Amazon's anti-bot
    // checks the sec-fetch-* + accept-encoding + sec-ch-ua combo and tilts
    // toward "real browser" when they all match. Helps a lot for borderline
    // cases though it can't beat outright IP bans.
    const browserHeaders = (ua: string): Record<string, string> => ({
      'User-Agent': ua,
      'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
      'Accept-Language': 'en-US,en;q=0.9',
      'Cache-Control': 'no-cache',
      'Pragma': 'no-cache',
      'Upgrade-Insecure-Requests': '1',
      'Sec-Fetch-Dest': 'document',
      'Sec-Fetch-Mode': 'navigate',
      'Sec-Fetch-Site': 'none',
      'Sec-Fetch-User': '?1',
      'Sec-Ch-Ua': '"Google Chrome";v="131", "Chromium";v="131", "Not_A Brand";v="24"',
      'Sec-Ch-Ua-Mobile': '?0',
      'Sec-Ch-Ua-Platform': '"Windows"',
    })

    // Two-attempt plan: real browser UA first, Googlebot UA as fallback.
    // 8s timeout per attempt keeps the grid fast — Cloudflare-blocked URLs
    // 403 quickly; slow hosts get one more try with Googlebot UA.
    let blockedByCloudflare = false
    for (const ua of [UA, GOOGLEBOT_UA]) {
      try {
        const res = await fetch(realUrl, {
          headers: browserHeaders(ua),
          redirect: 'follow',
          signal: AbortSignal.timeout(8000),
        })

        if (!res.ok) {
          lastHttpStatus = res.status
          if (isWafBlockStatus(res.status)) {
            blockedByCloudflare = true
            break // Don't bother with the second UA — it'll get the same 403.
          }
          continue
        }
        const html = await res.text()
        // Cloudflare interstitial returns 200 but the body is the challenge
        // page — detect that and treat it as a block.
        if (looksLikeCloudflareChallenge(html)) {
          blockedByCloudflare = true
          break
        }
        imageUrl = extractImage(html, realUrl)
        if (imageUrl) break
      } catch {
        // Timeout or network error — fall through to next attempt
        continue
      }
    }

    // No fallbacks to Google / Bing image search — those return wrong images
    // (different product matched by keyword). If extraction failed, surface a
    // clear error so the user knows exactly why the card is empty.
    if (!imageUrl) {
      let errMsg: string
      if (blockedByCloudflare) {
        errMsg = 'Blocked by Cloudflare — cannot extract image from this URL'
      } else if (lastHttpStatus) {
        errMsg = `Page returned HTTP ${lastHttpStatus}`
      } else {
        errMsg = 'Page took too long to load (>8s) and no image was found'
      }
      return NextResponse.json(
        { error: errMsg, blocked: blockedByCloudflare || undefined },
        { status: blockedByCloudflare ? 403 : (lastHttpStatus ?? 504) },
      )
    }

    return NextResponse.json({ imageUrl })
  } catch (err) {
    const raw = err instanceof Error ? err.message : 'Scrape failed'
    // Make the AbortSignal error human-readable
    const msg = /aborted|timeout|timed out/i.test(raw)
      ? 'Page took too long to load (>8s)'
      : raw
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
