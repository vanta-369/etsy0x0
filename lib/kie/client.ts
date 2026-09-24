// lib/kie/client.ts
// Client for kie.ai unified Market API + dedicated Flux Kontext / 4o Image endpoints.
// Auth: Bearer KIE_API_KEY. Tasks are async — createTask returns taskId, then poll
// recordInfo until state is "success" or "fail". Result URLs are inside resultJson
// (a stringified JSON with { resultUrls: string[] }).

const KIE_BASE = 'https://api.kie.ai/api/v1'

type AspectRatio = '1:1' | '4:3' | '3:4' | '16:9' | '9:16' | '3:2' | '2:3' | '21:9' | 'auto'
export type Resolution = '1K' | '2K' | '4K'

export interface KieRunOptions {
  prompt: string
  imageUrl: string
  aspectRatio?: AspectRatio
  resolution?: Resolution
}

interface CreateTaskResponse {
  code: number
  msg?: string
  data?: { taskId: string }
}

interface RecordInfoResponse {
  code: number
  msg?: string
  data?: {
    taskId: string
    state: 'waiting' | 'queuing' | 'generating' | 'success' | 'fail'
    resultJson?: string
    failCode?: string
    failMsg?: string
  }
}

// ─── Per-model adapters ──────────────────────────────────────────────────────

// Each adapter knows how to build the right kie.ai request for one model. The
// runner doesn't care which endpoint — adapters return either a "market" task
// (unified createTask) or a "dedicated" call (custom endpoint + poll path).

type DedicatedSpec = {
  kind: 'dedicated'
  createUrl: string
  pollUrl: (taskId: string) => string
  body: Record<string, unknown>
  // dedicated endpoints sometimes wrap taskId differently
  extractTaskId: (json: unknown) => string | null
  extractResultUrl: (json: unknown) => string | null
}

type MarketSpec = {
  kind: 'market'
  body: Record<string, unknown> // { model, input }
}

type AdapterSpec = MarketSpec | DedicatedSpec

interface ModelEntry {
  id: string         // internal id used by the UI
  label: string      // shown in the dropdown
  supportsImage: boolean // true = uses imageUrl, false = text-to-image only
  resolutions?: Resolution[] // omitted = no resolution control in UI
  build: (opts: KieRunOptions) => AdapterSpec
}

const ar = (a?: AspectRatio): AspectRatio => a ?? 'auto'
const res = (r: Resolution | undefined, allowed: Resolution[]): Resolution =>
  r && allowed.includes(r) ? r : allowed[0]

export const KIE_MODELS: ModelEntry[] = [
  {
    id: 'gpt-image-2',
    label: 'GPT Image 2',
    supportsImage: true,
    resolutions: ['1K', '2K', '4K'],
    build: ({ prompt, imageUrl, aspectRatio, resolution }) => ({
      kind: 'market',
      body: {
        model: 'gpt-image-2-image-to-image',
        input: { prompt, input_urls: [imageUrl], aspect_ratio: ar(aspectRatio), resolution: res(resolution, ['1K', '2K', '4K']) },
      },
    }),
  },
  {
    id: 'nano-banana-pro',
    label: 'Nano Banana Pro',
    supportsImage: true,
    resolutions: ['1K', '2K', '4K'],
    build: ({ prompt, imageUrl, aspectRatio, resolution }) => ({
      kind: 'market',
      body: {
        model: 'nano-banana-pro',
        input: { prompt, image_input: [imageUrl], aspect_ratio: ar(aspectRatio), resolution: res(resolution, ['1K', '2K', '4K']), output_format: 'png' },
      },
    }),
  },
  {
    id: 'seedream-4-5',
    label: 'Seedream 4.5',
    supportsImage: false,
    build: ({ prompt, aspectRatio }) => ({
      kind: 'market',
      body: {
        model: 'seedream/4.5-text-to-image',
        input: { prompt, aspect_ratio: aspectRatio === 'auto' ? '1:1' : (aspectRatio ?? '1:1'), quality: 'high' },
      },
    }),
  },
  {
    id: 'flux-2',
    label: 'Flux 2',
    supportsImage: true,
    resolutions: ['1K', '2K'],
    build: ({ prompt, imageUrl, aspectRatio, resolution }) => ({
      kind: 'market',
      body: {
        model: 'flux-2/pro-image-to-image',
        input: { prompt, input_urls: [imageUrl], aspect_ratio: ar(aspectRatio), resolution: res(resolution, ['1K', '2K']) },
      },
    }),
  },
  {
    id: 'nano-banana',
    label: 'Nano Banana API',
    supportsImage: true,
    build: ({ prompt, imageUrl, aspectRatio }) => ({
      kind: 'market',
      body: {
        model: 'google/nano-banana-edit',
        input: { prompt, image_urls: [imageUrl], image_size: aspectRatio === 'auto' ? '1:1' : (aspectRatio ?? '1:1'), output_format: 'png' },
      },
    }),
  },
  {
    id: 'seedream-api',
    label: 'Seedream API',
    supportsImage: false,
    build: ({ prompt, aspectRatio }) => ({
      kind: 'market',
      body: {
        model: 'seedream/seedream',
        input: { prompt, aspect_ratio: aspectRatio === 'auto' ? '1:1' : (aspectRatio ?? '1:1') },
      },
    }),
  },
  {
    id: '4o-image',
    label: '4o Image API',
    supportsImage: true,
    build: ({ prompt, imageUrl }) => ({
      kind: 'dedicated',
      createUrl: `${KIE_BASE}/gpt4o-image/generate`,
      pollUrl: (taskId) => `${KIE_BASE}/gpt4o-image/record-info?taskId=${encodeURIComponent(taskId)}`,
      body: { prompt, filesUrl: [imageUrl], size: '1024x1024', nVariants: 1, isEnhance: false, enableFallback: true },
      extractTaskId: (json) => (json as { data?: { taskId?: string } })?.data?.taskId ?? null,
      extractResultUrl: (json) => {
        const d = (json as { data?: { response?: { resultUrls?: string[] }, status?: string } })?.data
        return d?.response?.resultUrls?.[0] ?? null
      },
    }),
  },
  {
    id: 'flux-kontext',
    label: 'Flux.1 Kontext API',
    supportsImage: true,
    build: ({ prompt, imageUrl, aspectRatio }) => ({
      kind: 'dedicated',
      createUrl: `${KIE_BASE}/flux/kontext/generate`,
      pollUrl: (taskId) => `${KIE_BASE}/flux/kontext/record-info?taskId=${encodeURIComponent(taskId)}`,
      body: {
        prompt,
        inputImage: imageUrl,
        model: 'flux-kontext-pro',
        aspectRatio: ar(aspectRatio),
        outputFormat: 'png',
        enableTranslation: true,
      },
      extractTaskId: (json) => (json as { data?: { taskId?: string } })?.data?.taskId ?? null,
      extractResultUrl: (json) => {
        const d = (json as { data?: { response?: { resultImageUrl?: string, originImageUrl?: string } } })?.data
        return d?.response?.resultImageUrl ?? d?.response?.originImageUrl ?? null
      },
    }),
  },
  {
    id: 'imagen-4',
    label: 'Imagen 4',
    supportsImage: false,
    build: ({ prompt, aspectRatio }) => ({
      kind: 'market',
      body: {
        model: 'google/imagen4-ultra',
        input: { prompt, aspect_ratio: aspectRatio === 'auto' ? '1:1' : (aspectRatio ?? '1:1') },
      },
    }),
  },
  {
    id: 'ideogram-v3',
    label: 'Ideogram V3',
    supportsImage: false,
    build: ({ prompt, aspectRatio }) => ({
      kind: 'market',
      body: {
        model: 'ideogram/v3-text-to-image',
        input: { prompt, aspect_ratio: aspectRatio === 'auto' ? '1:1' : (aspectRatio ?? '1:1'), rendering_speed: 'BALANCED' },
      },
    }),
  },
  {
    id: 'ideogram-character',
    label: 'Ideogram Character',
    supportsImage: true,
    build: ({ prompt, imageUrl }) => ({
      kind: 'market',
      body: {
        model: 'ideogram/character',
        input: { prompt, character_reference_image: imageUrl, rendering_speed: 'BALANCED' },
      },
    }),
  },
  {
    id: 'grok-imagine',
    label: 'Grok Imagine',
    supportsImage: true,
    build: ({ prompt, imageUrl }) => ({
      kind: 'market',
      body: {
        model: 'grok-imagine/image-to-image',
        input: { prompt, image_urls: [imageUrl] },
      },
    }),
  },
  {
    id: 'qwen-image-edit',
    label: 'Qwen Image Edit',
    supportsImage: true,
    build: ({ prompt, imageUrl }) => ({
      kind: 'market',
      body: {
        model: 'qwen/image-edit',
        input: {
          prompt,
          image_url: imageUrl,
          image_size: 'square_hd',
          num_inference_steps: 25,
          guidance_scale: 4,
          output_format: 'png',
        },
      },
    }),
  },
  {
    id: 'z-image',
    label: 'Z-Image',
    supportsImage: false,
    build: ({ prompt, aspectRatio }) => ({
      kind: 'market',
      body: {
        model: 'z-image',
        input: { prompt, aspect_ratio: aspectRatio === 'auto' ? '1:1' : (aspectRatio ?? '1:1') },
      },
    }),
  },
  {
    id: 'nano-banana-2',
    label: 'Nano Banana 2',
    supportsImage: true,
    resolutions: ['1K', '2K', '4K'],
    build: ({ prompt, imageUrl, aspectRatio, resolution }) => ({
      kind: 'market',
      body: {
        model: 'nano-banana-2',
        input: { prompt, image_input: [imageUrl], aspect_ratio: ar(aspectRatio), resolution: res(resolution, ['1K', '2K', '4K']), output_format: 'png' },
      },
    }),
  },
]

export function getModel(id: string): ModelEntry | undefined {
  return KIE_MODELS.find(m => m.id === id)
}

// ─── Upload helper ───────────────────────────────────────────────────────────

// kie.ai's own base64 upload endpoint — returns a public URL we can pass back
// into createTask. Files auto-delete after 3 days, which is fine for transient
// transform inputs. Note: lives on the redpandaai.co host (api.kie.ai 404s).
const KIE_UPLOAD_URL = 'https://kieai.redpandaai.co/api/file-base64-upload'

interface UploadResponse {
  success?: boolean
  code?: number
  msg?: string
  data?: { downloadUrl?: string }
}

export async function uploadBase64ToKie(
  base64: string,
  apiKey: string,
  uploadPath = 'transform-inputs',
  fileName?: string,
): Promise<string> {
  // Always send as a data URL — some kie.ai endpoints require the prefix to
  // sniff the mime type. PNG is a safe default for our canvas-encoded inputs.
  const base64Data = base64.startsWith('data:') ? base64 : `data:image/png;base64,${base64}`

  const res = await fetch(KIE_UPLOAD_URL, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ base64Data, uploadPath, fileName }),
  })
  const text = await res.text()
  let json: UploadResponse = {}
  try { json = JSON.parse(text) } catch {}
  if (!res.ok || !json.data?.downloadUrl) {
    const detail = json.msg ?? text.slice(0, 200) ?? `HTTP ${res.status}`
    throw new Error(`kie.ai upload failed: ${detail}`)
  }
  return json.data.downloadUrl
}

// ─── One-shot helpers (not in the user-facing model dropdown) ────────────────

/**
 * Runs Recraft Remove Background on a base64 image and returns the public URL
 * of the alpha-channel PNG. Combines upload + createTask + poll.
 */
export async function removeBackgroundKie(base64: string, apiKey: string): Promise<string> {
  const imageUrl = await uploadBase64ToKie(base64, apiKey, 'remove-bg-inputs')

  const create = await fetch(`${KIE_BASE}/jobs/createTask`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model: 'recraft/remove-background', input: { image: imageUrl } }),
  })
  const createText = await create.text()
  let createJson: CreateTaskResponse = { code: 0 }
  try { createJson = JSON.parse(createText) } catch {}
  const taskId = createJson?.data?.taskId
  if (!create.ok || !taskId) {
    throw new Error(`recraft create failed: ${createJson?.msg ?? createText.slice(0, 200) ?? `HTTP ${create.status}`}`)
  }

  const start = Date.now()
  while (Date.now() - start < POLL_TIMEOUT_MS) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
    const poll = await fetch(`${KIE_BASE}/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`, {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    const pollJson = await poll.json().catch(() => ({})) as RecordInfoResponse
    const data = pollJson?.data
    if (!data) continue
    if (data.state === 'success') {
      let parsed: { resultUrls?: string[] } = {}
      try { parsed = JSON.parse(data.resultJson ?? '{}') } catch {}
      const url = parsed.resultUrls?.[0]
      if (!url) throw new Error('recraft success but no resultUrls')
      return url
    }
    if (data.state === 'fail') {
      throw new Error(`recraft failed: ${data.failMsg ?? data.failCode ?? 'unknown'}`)
    }
  }
  throw new Error('recraft remove-background timed out')
}

// ─── Runner ──────────────────────────────────────────────────────────────────

const MARKET_CREATE = `${KIE_BASE}/jobs/createTask`
const MARKET_POLL = (taskId: string) => `${KIE_BASE}/jobs/recordInfo?taskId=${encodeURIComponent(taskId)}`

const POLL_INTERVAL_MS = 3000
const POLL_TIMEOUT_MS = 5 * 60 * 1000 // 5 min cap per task

async function postJson(url: string, apiKey: string, body: unknown): Promise<unknown> {
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  })
  const text = await res.text()
  let json: unknown = {}
  try { json = JSON.parse(text) } catch {}
  if (!res.ok) {
    const msg = (json as { msg?: string; message?: string })?.msg
      ?? (json as { msg?: string; message?: string })?.message
      ?? `kie.ai HTTP ${res.status}`
    throw new Error(msg)
  }
  return json
}

async function getJson(url: string, apiKey: string): Promise<unknown> {
  const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } })
  const text = await res.text()
  try { return JSON.parse(text) } catch { return {} }
}

/**
 * Runs a kie.ai model end-to-end and returns the public URL of the generated image.
 * Throws on failure or timeout.
 */
export async function runKieModel(modelId: string, opts: KieRunOptions, apiKey: string): Promise<string> {
  const entry = getModel(modelId)
  if (!entry) throw new Error(`Unknown kie.ai model: ${modelId}`)
  const spec = entry.build(opts)

  // Submit
  const createUrl = spec.kind === 'market' ? MARKET_CREATE : spec.createUrl
  const createBody = spec.body
  const createJson = await postJson(createUrl, apiKey, createBody) as CreateTaskResponse | unknown

  let taskId: string | null = null
  if (spec.kind === 'market') {
    taskId = (createJson as CreateTaskResponse)?.data?.taskId ?? null
  } else {
    taskId = spec.extractTaskId(createJson)
  }
  if (!taskId) {
    const msg = (createJson as { msg?: string })?.msg ?? 'No taskId returned'
    throw new Error(`kie.ai createTask failed: ${msg}`)
  }

  // Poll
  const pollUrl = spec.kind === 'market' ? MARKET_POLL(taskId) : spec.pollUrl(taskId)
  const start = Date.now()
  while (Date.now() - start < POLL_TIMEOUT_MS) {
    await new Promise(r => setTimeout(r, POLL_INTERVAL_MS))
    const pollJson = await getJson(pollUrl, apiKey)

    if (spec.kind === 'market') {
      const data = (pollJson as RecordInfoResponse)?.data
      if (!data) continue
      if (data.state === 'success') {
        if (!data.resultJson) throw new Error('kie.ai success but no resultJson')
        let parsed: { resultUrls?: string[] } = {}
        try { parsed = JSON.parse(data.resultJson) } catch {}
        const url = parsed.resultUrls?.[0]
        if (!url) throw new Error('kie.ai resultJson missing resultUrls')
        return url
      }
      if (data.state === 'fail') {
        throw new Error(`kie.ai task failed: ${data.failMsg ?? data.failCode ?? 'unknown'}`)
      }
    } else {
      const url = spec.extractResultUrl(pollJson)
      if (url) return url
      const status = (pollJson as { data?: { status?: string, errorMessage?: string } })?.data
      if (status?.status === 'GENERATE_FAILED' || status?.status === 'FAILED') {
        throw new Error(`kie.ai task failed: ${status.errorMessage ?? 'unknown'}`)
      }
    }
  }
  throw new Error('kie.ai task timed out')
}
