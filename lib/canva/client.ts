// lib/canva/client.ts
// Canva Connect API client: OAuth 2.0 with PKCE + asset upload.
//
// Env vars required (all in .env.local):
//   CANVA_CLIENT_ID
//   CANVA_CLIENT_SECRET
//   CANVA_REDIRECT_URI  e.g. http://localhost:3000/api/canva/callback
//
// IMPORTANT: the redirect URI must be added to the integration's
// "Return navigation" settings in the Canva Developer Portal — exact match.

import { createHash, randomBytes } from 'crypto'

export const CANVA_AUTH_URL  = 'https://www.canva.com/api/oauth/authorize'
// Per Canva Connect docs (canva.dev/docs/connect/authentication) — note this
// lives on www.canva.com, NOT api.canva.com like the rest of the REST API.
export const CANVA_TOKEN_URL = 'https://www.canva.com/api/oauth/generate-access-token'
export const CANVA_UPLOAD_URL = 'https://api.canva.com/rest/v1/asset-uploads'

// asset:write to upload; asset:read so we can later verify what landed in
// the user's library (Canva's docs treat them as separate grants).
export const CANVA_SCOPES = ['asset:write', 'asset:read']

// Cookie names — all HTTP-only, used to round-trip OAuth state.
export const COOKIE_ACCESS  = 'canva_access_token'
export const COOKIE_REFRESH = 'canva_refresh_token'
export const COOKIE_EXPIRES = 'canva_expires_at'
export const COOKIE_VERIFIER = 'canva_pkce_verifier' // short-lived, deleted after callback
export const COOKIE_STATE    = 'canva_oauth_state'   // short-lived, deleted after callback

// ─── PKCE helpers ────────────────────────────────────────────────────────────

function base64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function generatePkce() {
  // 96 bytes → 128 base64url chars, matching Canva's docs example. Spec allows
  // 43–128 chars; the longer end is safer against any future tightening.
  const verifier  = base64url(randomBytes(96))
  const challenge = base64url(createHash('sha256').update(verifier).digest())
  return { verifier, challenge }
}

export function generateState(): string {
  return base64url(randomBytes(96))
}

// ─── Token exchange ──────────────────────────────────────────────────────────

interface TokenResponse {
  access_token: string
  refresh_token: string
  expires_in: number       // seconds
  token_type?: string
}

async function tokenRequest(body: URLSearchParams, clientId: string, clientSecret: string): Promise<TokenResponse> {
  const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64')
  const res = await fetch(CANVA_TOKEN_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  })
  const text = await res.text()
  let json: unknown
  try { json = JSON.parse(text) } catch { json = {} }
  if (!res.ok) {
    const msg = (json as { error_description?: string; message?: string })?.error_description
      ?? (json as { message?: string })?.message
      ?? `Canva token endpoint HTTP ${res.status}`
    throw new Error(msg)
  }
  return json as TokenResponse
}

export async function exchangeCodeForToken(
  code: string,
  verifier: string,
  clientId: string,
  clientSecret: string,
  redirectUri: string,
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: redirectUri,
  })
  return tokenRequest(body, clientId, clientSecret)
}

export async function refreshAccessToken(
  refreshToken: string,
  clientId: string,
  clientSecret: string,
): Promise<TokenResponse> {
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
  })
  return tokenRequest(body, clientId, clientSecret)
}

// ─── Asset upload ────────────────────────────────────────────────────────────

interface AssetUploadJob {
  job: {
    id: string
    status: 'in_progress' | 'success' | 'failed'
    asset?: {
      id: string
      name: string
      thumbnail?: { url: string }
    }
    error?: { code?: string; message?: string }
  }
}

/**
 * Upload a PNG/JPEG to the authenticated user's Canva account.
 * The asset shows up in the user's "Uploads" folder, ready to drag into any design.
 * Returns the Canva asset id and a thumbnail URL when available.
 */
export async function uploadAssetToCanva(
  fileBuffer: Buffer,
  name: string,
  accessToken: string,
): Promise<{ assetId: string; thumbnailUrl?: string; name: string }> {
  // Canva caps the unencoded name at 50 chars.
  const trimmed = name.slice(0, 50)
  const nameBase64 = Buffer.from(trimmed, 'utf8').toString('base64')

  const res = await fetch(CANVA_UPLOAD_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'Content-Type': 'application/octet-stream',
      'Asset-Upload-Metadata': JSON.stringify({ name_base64: nameBase64 }),
    },
    body: new Uint8Array(fileBuffer),
  })
  const text = await res.text()
  let json: AssetUploadJob | { message?: string } = {}
  try { json = JSON.parse(text) } catch {}
  if (!res.ok) {
    const msg = (json as { message?: string })?.message ?? `Canva upload HTTP ${res.status}`
    throw new Error(msg)
  }

  const job = (json as AssetUploadJob).job
  if (!job) throw new Error('Canva upload: no job in response')
  if (job.status === 'failed') {
    throw new Error(`Canva upload failed: ${job.error?.message ?? 'unknown'}`)
  }
  // For typical image sizes the job is "success" immediately; if it's
  // "in_progress" we'd need a follow-up GET, but image uploads usually
  // complete inside the initial response.
  if (job.status !== 'success' || !job.asset) {
    throw new Error(`Canva upload still in progress (job ${job.id}) — try again`)
  }
  return {
    assetId: job.asset.id,
    thumbnailUrl: job.asset.thumbnail?.url,
    name: job.asset.name,
  }
}
