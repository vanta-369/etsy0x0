const PRIVATE_IP_PATTERNS = [
  /^localhost$/i,
  /^127\.\d+\.\d+\.\d+$/,
  /^0\.0\.0\.0$/,
  /^10\.\d+\.\d+\.\d+$/,
  /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/,
  /^192\.168\.\d+\.\d+$/,
  /^::1$/,
  /^fc00:/i,
  /^fe80:/i,
]

function normalizeHostname(hostname: string): string {
  // Attempt to convert octal/hex/decimal-integer IP forms to dotted-decimal.
  // e.g. 0177.0.0.1 (octal) → 127.0.0.1, 0x7f000001 (hex) → 127.0.0.1
  // Pure decimal integer form: 2130706433 → 127.0.0.1
  const parts = hostname.split('.')

  // Single segment: could be a decimal integer like 2130706433
  if (parts.length === 1 && /^\d+$/.test(hostname)) {
    const int = parseInt(hostname, 10)
    if (int >= 0 && int <= 0xffffffff) {
      return [
        (int >>> 24) & 0xff,
        (int >>> 16) & 0xff,
        (int >>> 8) & 0xff,
        int & 0xff,
      ].join('.')
    }
  }

  // Four segments: normalize each from octal/hex to decimal
  if (parts.length === 4) {
    const normalized = parts.map(part => {
      if (/^0x[0-9a-f]+$/i.test(part)) return String(parseInt(part, 16))
      if (/^0\d+$/.test(part)) return String(parseInt(part, 8))
      return part
    })
    return normalized.join('.')
  }

  return hostname
}

export function isSafeUrl(urlString: string): boolean {
  let url: URL
  try {
    url = new URL(urlString)
  } catch {
    return false
  }

  if (!['http:', 'https:'].includes(url.protocol)) return false

  const hostname = normalizeHostname(url.hostname)
  for (const pattern of PRIVATE_IP_PATTERNS) {
    if (pattern.test(hostname)) return false
  }

  return true
}

export async function fetchSafe(
  urlString: string,
  maxBytes = 10 * 1024 * 1024
): Promise<ArrayBuffer> {
  if (!isSafeUrl(urlString)) {
    throw new Error(`Blocked URL: ${urlString}`)
  }

  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), 5000)

  try {
    const response = await fetch(urlString, {
      signal: controller.signal,
      redirect: 'error',  // changed from 'follow'
    })

    if (!response.ok) {
      throw new Error(`Failed to fetch: ${response.status}`)
    }

    const contentLength = response.headers.get('content-length')
    if (contentLength && parseInt(contentLength) > maxBytes) {
      throw new Error('Response too large')
    }

    const buffer = await response.arrayBuffer()
    if (buffer.byteLength > maxBytes) {
      throw new Error('Response too large')
    }

    return buffer
  } finally {
    clearTimeout(timeout)
  }
}
