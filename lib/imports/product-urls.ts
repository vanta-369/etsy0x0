export function pullImageFromCell(s: string): string | null {
  if (/favicon/i.test(s)) return null
  if (/^data:image\//i.test(s)) return s
  if (/^https?:\/\//i.test(s)) {
    if (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(s)) return s
    if (/\b(?:encrypted-tbn\d?\.gstatic\.com|lh\d\.googleusercontent\.com|tse\d?\.mm\.bing\.net)\b/i.test(s)) return s
    try {
      const u = new URL(s)
      if (u.hostname.includes('google.')) {
        const direct = u.searchParams.get('imgurl')
        if (direct) return decodeURIComponent(direct)
      }
    } catch { /* not a URL */ }
  }
  return null
}

// Keep product links and Google /goto redirects; exclude image and search URLs.
export function isProductPageUrl(s: string): boolean {
  if (!/^https?:\/\//i.test(s)) return false
  if (pullImageFromCell(s) === s) return false
  if (/\.(jpe?g|png|webp|gif|avif)(\?|$)/i.test(s)) return false
  try {
    const url = new URL(s)
    const host = url.hostname
    if (/favicon/i.test(url.pathname)) return false
    if (host.includes('google.')) {
      return url.pathname === '/goto' && !!url.searchParams.get('url')
    }
  } catch { return false }
  return true
}


// Prefer a named title column; scraped exports often use opaque CSS class headers.
export function titleFromImportRow(row: unknown[], headers: unknown[] = []): string | null {
  const candidates = row.flatMap((value, index) => {
    if (typeof value !== 'string') return []
    const text = value.trim()
    if (!text || /https?:\/\/|^data:image\//i.test(text)) return []
    if (/^(?:\d+|an?|one)\s+(?:second|minute|hour|day|week|month|year)s?(?:\s+ago)?$/i.test(text)) return []
    if (!/\p{L}/u.test(text)) return []
    return [{ text, header: String(headers[index] ?? '').trim() }]
  })
  const named = candidates.find(c => /^(?:(?:(?:product|listing|item)[ _-]*)?(?:title|name)|Q6A6Dc)$/i.test(c.header))
  return named?.text ?? candidates.sort((a, b) => b.text.length - a.text.length)[0]?.text ?? null
}
