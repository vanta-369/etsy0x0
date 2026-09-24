/**
 * POST /api/etsy/update-listing
 *
 * Full publish flow — original draft is NEVER touched:
 *
 *   Step 1 — GET  original listing → read title/description/tags/price/etc.
 *   Step 2 — POST create a new draft (copy) using the original's fields
 *   Step 3 — PATCH the copy with generated title / description / tags (if provided)
 *   Step 4 — POST each mockup image to the copy
 *   Step 5 — POST the design PNG as a digital file to the copy
 *   Step 6 — PUT  state=active to publish the copy  (optional, only if publish=true)
 *
 * Returns the new copied listing ID and URL so the client can track it.
 */

import { NextRequest, NextResponse } from 'next/server'
import { getAuthUser }               from '@/lib/auth/get-user'
import { getEtsyConnection }         from '@/lib/etsy/get-connection'

// ─── Types ────────────────────────────────────────────────────────────────────

interface CompositePayload { name: string; data: string /* base64 */ }
interface ListingPayload   { title: string; description: string; tags: string[] }
interface RequestBody {
  listing_id:  string           // original template listing ID
  design_name: string
  design_data: string           // base64 PNG
  composites:  CompositePayload[]
  listing:     ListingPayload | null
}

// ─── Etsy API helpers ─────────────────────────────────────────────────────────

const ETSY_BASE = 'https://openapi.etsy.com/v3'

function etsyApiKey(): string {
  const id     = process.env.ETSY_CLIENT_ID     ?? ''
  const secret = process.env.ETSY_CLIENT_SECRET ?? ''
  return secret ? `${id}:${secret}` : id
}

function etsyHeaders(token: string) {
  return {
    'Authorization': `Bearer ${token}`,
    'x-api-key':     etsyApiKey(),
  }
}

/** GET /listings/{listing_id} — read the original template */
async function getListing(listingId: string, token: string): Promise<{
  ok: boolean; data?: Record<string, unknown>; error?: string
}> {
  const res = await fetch(
    `${ETSY_BASE}/application/listings/${listingId}`,
    { headers: etsyHeaders(token) },
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    return { ok: false, error: `Get listing: ${(err as Record<string,unknown>).error_description ?? res.status}` }
  }
  return { ok: true, data: await res.json() }
}

/** POST /shops/{shop_id}/listings — create a new draft (copy) */
async function createDraftCopy(
  shopId: string, token: string,
  original: Record<string, unknown>,
  override: ListingPayload | null,
): Promise<{ ok: boolean; listing_id?: string; error?: string }> {
  // Use generated copy if provided, otherwise inherit from original
  const title       = override?.title       ?? String(original.title ?? 'Copy')
  const description = override?.description ?? String(original.description ?? '')
  const tags        = override?.tags        ?? (original.tags as string[] | undefined) ?? []

  // Minimum required fields for createListing
  const body: Record<string, unknown> = {
    title:       title.slice(0, 140),
    description,
    tags:        tags.slice(0, 13),
    // Carry over pricing / inventory fields from original
    price:       (original.price as { amount?: number; divisor?: number } | undefined)
                   ? Number((original.price as { amount: number; divisor: number }).amount)
                     / Number((original.price as { amount: number; divisor: number }).divisor)
                   : 0.20,
    quantity:    Number(original.quantity ?? 999),
    who_made:    original.who_made  ?? 'i_did',
    when_made:   original.when_made ?? 'made_to_order',
    taxonomy_id: original.taxonomy_id ?? 0,
    is_supply:   original.is_supply  ?? false,
    // Digital products have type='download', physical need shipping_profile_id
    type:        original.type ?? 'download',
  }

  // Carry shipping / return policy for physical listings
  if (body.type !== 'download') {
    if (original.shipping_profile_id) body.shipping_profile_id = original.shipping_profile_id
    if (original.return_policy_id)    body.return_policy_id    = original.return_policy_id
  }

  const res = await fetch(
    `${ETSY_BASE}/application/shops/${shopId}/listings`,
    {
      method:  'POST',
      headers: { ...etsyHeaders(token), 'Content-Type': 'application/json' },
      body:    JSON.stringify(body),
    },
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    return { ok: false, error: `Create copy: ${(err as Record<string,unknown>).error_description ?? res.status}` }
  }
  const data = await res.json()
  return { ok: true, listing_id: String(data.listing_id) }
}

/** PATCH /shops/{shop_id}/listings/{listing_id} — update generated text on the copy */
async function patchListing(
  shopId: string, listingId: string, token: string,
  listing: ListingPayload,
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `${ETSY_BASE}/application/shops/${shopId}/listings/${listingId}`,
    {
      method:  'PATCH',
      headers: { ...etsyHeaders(token), 'Content-Type': 'application/json' },
      body:    JSON.stringify({
        title:       listing.title.slice(0, 140),
        description: listing.description,
        tags:        listing.tags.slice(0, 13),
      }),
    },
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    return { ok: false, error: `Patch listing: ${(err as Record<string,unknown>).error_description ?? res.status}` }
  }
  return { ok: true }
}

/** POST /shops/{shop_id}/listings/{listing_id}/images — upload one mockup image */
async function uploadImage(
  shopId: string, listingId: string, token: string,
  imageBase64: string, filename: string, rank: number,
): Promise<{ ok: boolean; error?: string }> {
  const binary   = Buffer.from(imageBase64, 'base64')
  const boundary = `----EtsyScratchBoundary${Date.now()}`
  const parts: Buffer[] = []
  const addField = (name: string, value: string) =>
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  addField('rank', String(rank))
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="${filename}"\r\nContent-Type: image/jpeg\r\n\r\n`))
  parts.push(binary)
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`))
  const body = Buffer.concat(parts)

  const res = await fetch(
    `${ETSY_BASE}/application/shops/${shopId}/listings/${listingId}/images`,
    {
      method:  'POST',
      headers: { ...etsyHeaders(token), 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(body.byteLength) },
      body,
    },
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    return { ok: false, error: `Image "${filename}": ${(err as Record<string,unknown>).error_description ?? res.status}` }
  }
  return { ok: true }
}

/** POST /shops/{shop_id}/listings/{listing_id}/files — upload digital PNG */
async function uploadFile(
  shopId: string, listingId: string, token: string,
  fileBase64: string, filename: string,
): Promise<{ ok: boolean; error?: string }> {
  const binary   = Buffer.from(fileBase64, 'base64')
  const boundary = `----EtsyScratchFileBoundary${Date.now()}`
  const parts: Buffer[] = []
  const addField = (name: string, value: string) =>
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`))
  addField('name', filename)
  addField('rank', '1')
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`))
  parts.push(binary)
  parts.push(Buffer.from(`\r\n--${boundary}--\r\n`))
  const body = Buffer.concat(parts)

  const res = await fetch(
    `${ETSY_BASE}/application/shops/${shopId}/listings/${listingId}/files`,
    {
      method:  'POST',
      headers: { ...etsyHeaders(token), 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': String(body.byteLength) },
      body,
    },
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    return { ok: false, error: `Digital file: ${(err as Record<string,unknown>).error_description ?? res.status}` }
  }
  return { ok: true }
}

/** PATCH listing state=active — publish the copy */
async function publishListing(
  shopId: string, listingId: string, token: string,
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(
    `${ETSY_BASE}/application/shops/${shopId}/listings/${listingId}`,
    {
      method:  'PATCH',
      headers: { ...etsyHeaders(token), 'Content-Type': 'application/json' },
      body:    JSON.stringify({ state: 'active' }),
    },
  )
  if (!res.ok) {
    const err = await res.json().catch(() => ({}))
    return { ok: false, error: `Publish: ${(err as Record<string,unknown>).error_description ?? res.status}` }
  }
  return { ok: true }
}

// ─── Route handler ────────────────────────────────────────────────────────────

export async function POST(req: NextRequest) {
  // ── Auth ──────────────────────────────────────────────────────────────────
  let userId: string
  try {
    const user = await getAuthUser()
    userId = user.id
  } catch {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // ── Etsy connection (auto-refreshes if near expiry) ───────────────────────
  const conn = await getEtsyConnection(userId)
  if (!conn) {
    return NextResponse.json(
      { error: 'Etsy token expired or not connected. Go to Settings → Etsy Integration → Reconnect.' },
      { status: 403 },
    )
  }
  if (!conn.shop_id) {
    return NextResponse.json({ error: 'No Etsy shop found on your account.' }, { status: 403 })
  }

  const ETSY_TOKEN = conn.access_token
  const ETSY_SHOP  = conn.shop_id

  // ── Body ──────────────────────────────────────────────────────────────────
  let body: RequestBody
  try { body = await req.json() }
  catch { return NextResponse.json({ error: 'Invalid request body' }, { status: 400 }) }

  const { listing_id, design_name, design_data, composites, listing } = body

  if (!/^\d{8,12}$/.test(listing_id ?? '')) {
    return NextResponse.json({ error: 'Invalid listing_id' }, { status: 400 })
  }

  const errors:  string[] = []
  const stepLog: string[] = []

  // ── Step 1: Read original (template) ─────────────────────────────────────
  const getResult = await getListing(listing_id, ETSY_TOKEN)
  if (!getResult.ok) {
    return NextResponse.json({ error: getResult.error }, { status: 502 })
  }
  const original = getResult.data!
  stepLog.push(`✓ Original listing "${original.title}" read (ID: ${listing_id})`)

  // ── Step 2: Create a new draft copy ──────────────────────────────────────
  const createResult = await createDraftCopy(ETSY_SHOP, ETSY_TOKEN, original, listing)
  if (!createResult.ok) {
    return NextResponse.json({ error: createResult.error, steps: stepLog }, { status: 502 })
  }
  const copyId = createResult.listing_id!
  stepLog.push(`✓ Draft copy created (ID: ${copyId}) — original untouched`)

  // ── Step 3: Apply generated title/description/tags to the copy ───────────
  if (listing) {
    const r = await patchListing(ETSY_SHOP, copyId, ETSY_TOKEN, listing)
    if (r.ok) stepLog.push('✓ Generated title / description / tags applied to copy')
    else      errors.push(r.error!)
  }

  // ── Step 4: Upload mockup images to the copy ──────────────────────────────
  let imageRank = 1
  for (const comp of composites ?? []) {
    if (!comp.data) continue
    const safeName = comp.name.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) + '.jpg'
    const r = await uploadImage(ETSY_SHOP, copyId, ETSY_TOKEN, comp.data, safeName, imageRank)
    if (r.ok) { stepLog.push(`✓ Image "${comp.name}" uploaded to copy`); imageRank++ }
    else      errors.push(r.error!)
  }

  // ── Step 5: Upload design PNG as digital file to the copy ─────────────────
  if (design_data) {
    const safeName = (design_name ?? 'design').replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 80) + '.png'
    const r = await uploadFile(ETSY_SHOP, copyId, ETSY_TOKEN, design_data, safeName)
    if (r.ok) stepLog.push('✓ Digital PNG uploaded to copy')
    else      errors.push(r.error!)
  }

  // ── Step 6: Publish the copy ──────────────────────────────────────────────
  if (!errors.length) {
    const r = await publishListing(ETSY_SHOP, copyId, ETSY_TOKEN)
    if (r.ok) stepLog.push('✓ Copy published (active)')
    else      errors.push(r.error!)
  } else {
    stepLog.push('⚠ Publish skipped — fix errors above first')
  }

  // ── Response ──────────────────────────────────────────────────────────────
  console.log('[etsy/update-listing]', stepLog)
  if (errors.length) console.warn('[etsy/update-listing] partial errors:', errors)

  return NextResponse.json({
    original_listing_id: listing_id,
    copy_listing_id:     copyId,
    etsy_url:            `https://www.etsy.com/listing/${copyId}`,
    steps:               stepLog,
    errors,
  })
}
