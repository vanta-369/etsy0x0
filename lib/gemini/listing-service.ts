/**
 * lib/gemini/listing-service.ts
 *
 * Etsy listing copy generator using the Google Gemini API directly.
 * Multimodal (text + optional image) and forces JSON-only output via
 * Gemini's structured-output mode (`response_mime_type: application/json`
 * + `response_schema`), so the response always parses cleanly.
 *
 * Env: GEMINI_API_KEY (falls back to GOOGLE_API_KEY for compatibility).
 *
 * Usage:
 *   import { generateListing } from '@/lib/gemini/listing-service'
 *   const listing = await generateListing({ title, prompt, imageBase64 })
 */

const GEMINI_MODEL = process.env.GEMINI_MODEL ?? 'gemini-2.5-flash'
const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta'

export interface ListingResult {
  title:             string
  description:       string
  tags:              string[]
  price_suggestion:  string
  primary_color:     string
  secondary_color:   string
}

export interface GenerateListingInput {
  /** Product / design title for context */
  title:         string
  /** Optional seller prompt / extra instructions */
  prompt?:       string
  /** Base64-encoded PNG/JPEG image for visual analysis (no data: prefix) */
  imageBase64?:  string
}

const SYSTEM_INSTRUCTION = `You are an expert Etsy seller copywriter who specialises in print-on-demand products.
Generate a complete, highly-optimised Etsy product listing.
Rules:
- Exactly 13 tags, each max 20 characters.
- Tags must be single phrases (no # symbol).
- Title must not exceed 140 characters and front-load the main keyword.
- Description must be plain text (3-5 paragraphs, benefits-focused) — no markdown.
- Include size / material placeholders in the description.
- primary_color and secondary_color describe the main design colours.`

// Tells Gemini to return JSON matching this exact shape. The model is
// constrained at decode time, so the output is always valid JSON when this
// schema is provided.
const RESPONSE_SCHEMA = {
  type: 'OBJECT',
  properties: {
    title:            { type: 'STRING', description: 'SEO-optimised Etsy title (max 140 chars)' },
    description:      { type: 'STRING', description: '3-5 paragraphs of plain-text description' },
    tags:             { type: 'ARRAY', items: { type: 'STRING' }, description: 'Exactly 13 single-phrase tags, each ≤ 20 chars' },
    price_suggestion: { type: 'STRING', description: 'Suggested price range in USD' },
    primary_color:    { type: 'STRING' },
    secondary_color:  { type: 'STRING' },
  },
  required: ['title', 'description', 'tags', 'price_suggestion', 'primary_color', 'secondary_color'],
}

interface GeminiPart {
  text?: string
  inline_data?: { mime_type: string; data: string }
}

interface GeminiResponse {
  candidates?: Array<{
    content?: { parts?: Array<{ text?: string }> }
    finishReason?: string
  }>
  error?: { message?: string; status?: string }
  promptFeedback?: { blockReason?: string }
}

export async function generateListing(
  input: GenerateListingInput,
  apiKey?: string,
): Promise<ListingResult> {
  const key = apiKey ?? process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY
  if (!key) throw new Error('GEMINI_API_KEY is not set')

  const userText = input.prompt
    ? `Design title: "${input.title}"\n\nExtra instructions: ${input.prompt}\n\nGenerate an Etsy listing for this design.`
    : `Design title: "${input.title}"\n\nGenerate an Etsy listing for this design.`

  // Build the parts — image first (when supplied), then text. Gemini accepts
  // base64 inline_data for images directly in the prompt.
  const parts: GeminiPart[] = []
  if (input.imageBase64) {
    parts.push({
      inline_data: {
        mime_type: 'image/png',
        data: input.imageBase64,
      },
    })
  }
  parts.push({ text: userText })

  const body = {
    contents: [{ role: 'user', parts }],
    systemInstruction: { parts: [{ text: SYSTEM_INSTRUCTION }] },
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 1024,
      // Force valid JSON output by constraining the decoder to the schema.
      responseMimeType: 'application/json',
      responseSchema: RESPONSE_SCHEMA,
    },
  }

  const url = `${GEMINI_API_BASE}/models/${encodeURIComponent(GEMINI_MODEL)}:generateContent?key=${encodeURIComponent(key)}`
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })

  const data = (await res.json().catch(() => ({}))) as GeminiResponse

  if (!res.ok) {
    const msg = data?.error?.message ?? `Gemini API error ${res.status}`
    throw new Error(msg)
  }

  // Safety blocks surface here — surface a useful error instead of "empty response".
  if (data.promptFeedback?.blockReason) {
    throw new Error(`Gemini blocked the prompt: ${data.promptFeedback.blockReason}`)
  }
  const finishReason = data.candidates?.[0]?.finishReason
  if (finishReason && finishReason !== 'STOP' && finishReason !== 'MAX_TOKENS') {
    throw new Error(`Gemini finished with reason: ${finishReason}`)
  }

  // Gemini sometimes splits the response across multiple parts; concatenate
  // them all so we don't lose the second half of the JSON.
  const rawText = (data?.candidates?.[0]?.content?.parts ?? [])
    .map(p => p?.text ?? '')
    .join('')
    .trim()
  if (!rawText) throw new Error('Empty response from Gemini')

  // Robust JSON extraction. The schema constraint *usually* gives us pure
  // JSON, but if the model wraps in markdown fences, leading prose, or
  // multiple objects we extract the first balanced { … } block.
  const parseLenient = (txt: string): ListingResult => {
    // 1) Strip markdown code fences anywhere.
    let s = txt.replace(/```(?:json)?/gi, '').trim()
    // 2) Try a direct parse first.
    try { return JSON.parse(s) as ListingResult } catch { /* fall through */ }
    // 3) Find the first top-level balanced `{ … }` block.
    const start = s.indexOf('{')
    if (start === -1) throw new Error('no JSON object in response')
    let depth = 0
    let end = -1
    for (let i = start; i < s.length; i++) {
      const ch = s[i]
      if (ch === '{') depth++
      else if (ch === '}') { depth--; if (depth === 0) { end = i; break } }
    }
    if (end === -1) throw new Error('unbalanced JSON object in response')
    s = s.slice(start, end + 1)
    return JSON.parse(s) as ListingResult
  }

  let listing: ListingResult
  try {
    listing = parseLenient(rawText)
  } catch (err) {
    // Surface what came back so the user/dev can see why parsing failed.
    console.error('[generateListing] failed to parse Gemini response:', rawText)
    const inner = err instanceof Error ? err.message : 'unknown'
    const snippet = rawText.slice(0, 200).replace(/\s+/g, ' ')
    throw new Error(`Failed to parse Gemini JSON (${inner}). Response: ${snippet}${rawText.length > 200 ? '…' : ''}`)
  }

  // Enforce constraints client-side too (defense in depth).
  listing.title = (listing.title ?? '').slice(0, 140)
  if (!Array.isArray(listing.tags)) listing.tags = []
  listing.tags = listing.tags.slice(0, 13).map((t) => String(t).slice(0, 20))

  return listing
}
