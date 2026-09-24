'use client'

import { useState, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { toast } from 'sonner'

// ─── Types ───────────────────────────────────────────────────────────────────

interface ApiKey {
  id: string
  provider: string
  label: string
  key: string
  email: string
  addedAt: string
}

// ─── Providers ────────────────────────────────────────────────────────────────

const PROVIDERS = [
  { id: 'openai',    name: 'OpenAI (GPT-4)',          url: 'https://platform.openai.com/api-keys',              color: '#10a37f' },
  { id: 'anthropic', name: 'Anthropic (Claude)',       url: 'https://console.anthropic.com/settings/keys',       color: '#d4623a' },
  { id: 'openrouter',name: 'OpenRouter',               url: 'https://openrouter.ai/keys',                         color: '#5b41ff' },
  { id: 'mistral',   name: 'Mistral AI',               url: 'https://console.mistral.ai/api-keys',               color: '#ff7000' },
  { id: 'groq',      name: 'Groq',                     url: 'https://console.groq.com/keys',                     color: '#f55036' },
  { id: 'cohere',    name: 'Cohere',                   url: 'https://dashboard.cohere.com/api-keys',             color: '#39594d' },
  { id: 'together',  name: 'Together AI',              url: 'https://api.together.xyz/settings/api-keys',        color: '#7c3aed' },
  { id: 'replicate', name: 'Replicate',                url: 'https://replicate.com/account/api-tokens',          color: '#000000' },
  { id: 'perplexity',name: 'Perplexity',               url: 'https://www.perplexity.ai/settings/api',            color: '#20b8cd' },
  { id: 'custom',    name: 'Custom / Other',           url: '',                                                   color: '#6b7280' },
]

function uid() { return crypto.randomUUID() }

const STORAGE_KEY = 'etsycratch_api_keys'

function loadKeys(): ApiKey[] {
  try { return JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') } catch { return [] }
}
function saveKeys(keys: ApiKey[]) {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(keys))
}

interface EtsyStatus {
  connected:    boolean
  etsy_user_id?: string
  shop_id?:      string
  shop_name?:    string
  connected_at?: string
}

// ─── Main page ────────────────────────────────────────────────────────────────

export default function SettingsPage() {
  const router = useRouter()
  const [keys, setKeys] = useState<ApiKey[]>([])
  const [showKey, setShowKey] = useState<Set<string>>(new Set())

  // New-key form state
  const [provider, setProvider] = useState(PROVIDERS[0].id)
  const [label, setLabel] = useState('')
  const [email, setEmail] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [testing, setTesting] = useState(false)

  // Etsy OAuth connection status
  const [etsy, setEtsy]             = useState<EtsyStatus>({ connected: false })
  const [etsyLoading, setEtsyLoading] = useState(true)
  const [disconnecting, setDisconnecting] = useState(false)

  useEffect(() => {
    setKeys(loadKeys())
    // Check for OAuth result param (?etsy=connected / ?etsy=error)
    const params = new URLSearchParams(window.location.search)
    const etsyParam = params.get('etsy')
    if (etsyParam === 'connected') {
      toast.success('Etsy account connected!')
      window.history.replaceState({}, '', window.location.pathname)
    } else if (etsyParam === 'error') {
      const reason = params.get('reason') ?? 'unknown'
      toast.error(`Etsy connection failed: ${reason}`)
      window.history.replaceState({}, '', window.location.pathname)
    }
    // Load connection status
    fetch('/api/etsy/status')
      .then(r => r.json())
      .then(d => setEtsy(d))
      .catch(() => setEtsy({ connected: false }))
      .finally(() => setEtsyLoading(false))
  }, [])

  const disconnectEtsy = async () => {
    if (!confirm('Disconnect your Etsy account?')) return
    setDisconnecting(true)
    try {
      await fetch('/api/etsy/disconnect', { method: 'POST' })
      setEtsy({ connected: false })
      toast.success('Etsy account disconnected')
    } catch {
      toast.error('Failed to disconnect')
    }
    setDisconnecting(false)
  }

  const selectedProvider = PROVIDERS.find(p => p.id === provider) ?? PROVIDERS[0]

  // ── Add key ──────────────────────────────────────────────────────────────

  const addKey = () => {
    if (!apiKey.trim()) { toast.error('Enter an API key'); return }
    const newKey: ApiKey = {
      id: uid(),
      provider,
      label: label.trim() || selectedProvider.name,
      key: apiKey.trim(),
      email: email.trim(),
      addedAt: new Date().toISOString(),
    }
    const updated = [...keys, newKey]
    setKeys(updated)
    saveKeys(updated)
    setApiKey(''); setLabel(''); setEmail('')
    toast.success(`${selectedProvider.name} key added`)
  }

  // ── Delete key ───────────────────────────────────────────────────────────

  const deleteKey = (id: string) => {
    const updated = keys.filter(k => k.id !== id)
    setKeys(updated)
    saveKeys(updated)
    toast.success('Key removed')
  }

  // ── Toggle visibility ────────────────────────────────────────────────────

  const toggleShow = (id: string) => {
    setShowKey(prev => {
      const n = new Set(prev)
      n.has(id) ? n.delete(id) : n.add(id)
      return n
    })
  }

  // ── Copy key ─────────────────────────────────────────────────────────────

  const copyKey = (key: string) => {
    navigator.clipboard.writeText(key)
    toast.success('Copied to clipboard')
  }

  // ── Test key ─────────────────────────────────────────────────────────────

  const testKey = async (k: ApiKey) => {
    setTesting(true)
    try {
      if (k.provider === 'anthropic') {
        const res = await fetch('/api/test-api-key', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ provider: k.provider, key: k.key }),
        })
        const data = await res.json()
        if (res.ok && data.ok) toast.success('Key is valid!')
        else toast.error(data.error || 'Key test failed')
      } else {
        toast.info('Test not implemented for this provider yet')
      }
    } catch { toast.error('Test failed') }
    setTesting(false)
  }

  // ── Mask key ─────────────────────────────────────────────────────────────

  const maskKey = (k: string) => k.length <= 8 ? '••••••••' : k.slice(0, 6) + '••••••••••••••••••' + k.slice(-4)

  // ── Provider dot ─────────────────────────────────────────────────────────

  const ProviderDot = ({ id }: { id: string }) => {
    const p = PROVIDERS.find(p => p.id === id)
    return (
      <span className="w-2.5 h-2.5 rounded-full shrink-0 inline-block" style={{ background: p?.color ?? '#6b7280' }} />
    )
  }

  // ── Render ────────────────────────────────────────────────────────────────

  return (
    <div className="flex flex-col min-h-screen">

      {/* Header */}
      <header className="bg-[#161618] border-b border-[#2a2a2a] px-5 py-3 flex items-center gap-4">
        <button onClick={() => router.push('/projects')}
          className="flex items-center gap-2 text-gray-400 hover:text-white transition-colors">
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
          <span className="text-sm">Back</span>
        </button>
        <div className="h-5 w-px bg-[#333]" />
        <div className="w-9 h-9 rounded-lg bg-[#1e1e20] border border-[#333] flex items-center justify-center shrink-0">
          <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
          </svg>
        </div>
        <h1 className="text-lg font-bold text-white">AI Models & API Keys</h1>
        <div className="flex-1" />
        <span className="text-sm text-gray-500">{keys.length} key{keys.length !== 1 ? 's' : ''} saved</span>
      </header>

      <div className="flex-1 max-w-4xl mx-auto w-full px-5 py-8 space-y-8">

        {/* ══ ETSY INTEGRATION — OAUTH ══ */}
        <div className="bg-[#161618] border border-[#2a2a2a] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#2a2a2a] flex items-center gap-3">
            <div className="w-6 h-6 rounded bg-orange-500/20 border border-orange-500/30 flex items-center justify-center shrink-0">
              <span className="text-orange-400 font-black text-xs">E</span>
            </div>
            <h2 className="text-sm font-semibold text-white">Etsy Integration</h2>
            {/* live status pill */}
            {!etsyLoading && (
              <span className={`ml-auto flex items-center gap-1.5 text-xs font-medium px-2.5 py-1 rounded-full border ${
                etsy.connected
                  ? 'bg-green-500/10 border-green-500/30 text-green-400'
                  : 'bg-[#2a2a2a] border-[#333] text-gray-500'
              }`}>
                <span className={`w-1.5 h-1.5 rounded-full ${etsy.connected ? 'bg-green-400' : 'bg-gray-600'}`} />
                {etsy.connected ? 'Connected' : 'Not connected'}
              </span>
            )}
          </div>

          <div className="p-6">
            {etsyLoading ? (
              <div className="flex items-center gap-2 text-xs text-gray-500 py-2">
                <svg className="w-3.5 h-3.5 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                Checking connection…
              </div>
            ) : etsy.connected ? (
              /* ── Connected state ── */
              <div className="space-y-4">
                <div className="flex items-start gap-4 p-4 rounded-xl bg-green-500/5 border border-green-500/20">
                  <div className="w-9 h-9 rounded-xl bg-green-500/15 border border-green-500/25 flex items-center justify-center shrink-0">
                    <svg className="w-4 h-4 text-green-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                  </div>
                  <div className="min-w-0 flex-1 space-y-1">
                    {etsy.shop_name && (
                      <p className="text-sm font-semibold text-white">{etsy.shop_name}</p>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-xs text-gray-500">
                      {etsy.shop_id    && <span>Shop ID: <span className="font-mono text-gray-400">{etsy.shop_id}</span></span>}
                      {etsy.etsy_user_id && <span>User ID: <span className="font-mono text-gray-400">{etsy.etsy_user_id}</span></span>}
                    </div>
                    {etsy.connected_at && (
                      <p className="text-xs text-gray-600">
                        Connected {new Date(etsy.connected_at).toLocaleDateString()}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between">
                  <p className="text-xs text-gray-600">
                    Tokens are stored securely on the server — never in your browser.
                  </p>
                  <button
                    onClick={disconnectEtsy}
                    disabled={disconnecting}
                    className="flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-red-500/10 border border-red-500/20 text-red-400 hover:bg-red-500/20 transition-colors disabled:opacity-40"
                  >
                    {disconnecting ? 'Disconnecting…' : 'Disconnect'}
                  </button>
                </div>
              </div>
            ) : (
              /* ── Not connected state ── */
              <div className="space-y-4">
                <p className="text-sm text-gray-400 leading-relaxed">
                  Connect your Etsy account to push listings, mockup images, and digital files
                  directly from this app. Uses secure OAuth 2.0 — no passwords stored.
                </p>
                <div className="flex items-center gap-3 p-3 rounded-xl bg-[#1a1a1c] border border-[#2a2a2a] text-xs text-gray-500">
                  <svg className="w-4 h-4 text-gray-600 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  Make sure <code className="px-1 py-0.5 rounded bg-[#222] text-gray-400">ETSY_CLIENT_ID</code> and <code className="px-1 py-0.5 rounded bg-[#222] text-gray-400">ETSY_REDIRECT_URI</code> are set in <code className="px-1 py-0.5 rounded bg-[#222] text-gray-400">.env.local</code> before connecting.
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-xs text-gray-600">
                    Grants: listings read/write/delete, shop info, transactions read
                  </span>
                  <a
                    href="/api/etsy/connect"
                    className="flex items-center gap-2 px-4 py-2.5 rounded-xl text-sm font-bold bg-orange-500 hover:bg-orange-400 text-black transition-colors"
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                    </svg>
                    Connect with Etsy
                  </a>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* ══ ADD NEW KEY FORM ══ */}
        <div className="bg-[#161618] border border-[#2a2a2a] rounded-2xl overflow-hidden">
          <div className="px-6 py-4 border-b border-[#2a2a2a] flex items-center gap-3">
            <svg className="w-4 h-4 text-purple-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
            </svg>
            <h2 className="text-sm font-semibold text-white">Add New API Key</h2>
          </div>

          <div className="p-6 space-y-4">
            {/* Row 1: provider + get key link */}
            <div className="flex gap-3 items-center flex-wrap">
              <select
                value={provider}
                onChange={e => setProvider(e.target.value)}
                className="bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 focus:outline-none focus:border-purple-500 transition-colors"
              >
                {PROVIDERS.map(p => (
                  <option key={p.id} value={p.id}>{p.name}</option>
                ))}
              </select>

              {selectedProvider.url && (
                <a
                  href={selectedProvider.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1.5 text-xs font-medium px-3 py-2.5 rounded-xl border transition-colors"
                  style={{ borderColor: selectedProvider.color + '60', color: selectedProvider.color }}
                >
                  <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                  </svg>
                  Get {selectedProvider.name} Key
                </a>
              )}
            </div>

            {/* Row 2: label + email */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="space-y-1">
                <label className="text-xs text-gray-500 uppercase tracking-wide">Label (optional)</label>
                <input
                  type="text"
                  value={label}
                  onChange={e => setLabel(e.target.value)}
                  placeholder={`My ${selectedProvider.name} key`}
                  className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-purple-500 transition-colors"
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs text-gray-500 uppercase tracking-wide">Account Email (optional)</label>
                <input
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  placeholder="you@example.com"
                  className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-purple-500 transition-colors"
                />
              </div>
            </div>

            {/* Row 3: API key input + add button */}
            <div className="flex gap-3 items-center">
              <div className="flex-1 relative">
                <input
                  type="password"
                  value={apiKey}
                  onChange={e => setApiKey(e.target.value)}
                  onKeyDown={e => e.key === 'Enter' && addKey()}
                  placeholder="Paste your API key here..."
                  className="w-full bg-[#0f0f0f] border border-[#333] rounded-xl px-3 py-2.5 text-sm text-gray-200 placeholder-gray-600 focus:outline-none focus:border-purple-500 transition-colors font-mono"
                />
              </div>
              <button
                onClick={addKey}
                disabled={!apiKey.trim()}
                className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-purple-600 hover:bg-purple-500 text-white transition-colors disabled:opacity-40 disabled:cursor-not-allowed shrink-0"
              >
                + Add Key
              </button>
            </div>
          </div>
        </div>

        {/* ══ SAVED KEYS LIST ══ */}
        {keys.length > 0 ? (
          <div className="space-y-3">
            <h2 className="text-sm font-semibold text-gray-400 uppercase tracking-wide px-1">Saved Keys ({keys.length})</h2>

            {keys.map(k => {
              const p = PROVIDERS.find(p => p.id === k.provider) ?? PROVIDERS[PROVIDERS.length - 1]
              const isVisible = showKey.has(k.id)
              return (
                <div key={k.id} className="bg-[#161618] border border-[#2a2a2a] rounded-2xl px-5 py-4 flex items-center gap-4 group">

                  {/* Provider dot + info */}
                  <div className="flex items-center gap-3 min-w-0 flex-1">
                    <span className="w-3 h-3 rounded-full shrink-0" style={{ background: p.color }} />
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="text-sm font-medium text-white truncate">{k.label}</span>
                        <span className="text-[10px] px-1.5 py-0.5 rounded-md bg-[#2a2a2a] text-gray-400">{p.name}</span>
                        {k.email && <span className="text-xs text-gray-500">{k.email}</span>}
                      </div>
                      <div className="flex items-center gap-2 mt-1">
                        <span className="text-xs font-mono text-gray-500">
                          {isVisible ? k.key : maskKey(k.key)}
                        </span>
                      </div>
                    </div>
                  </div>

                  {/* Actions */}
                  <div className="flex items-center gap-1 shrink-0">
                    {/* Toggle visibility */}
                    <button
                      onClick={() => toggleShow(k.id)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors"
                      title={isVisible ? 'Hide key' : 'Show key'}
                    >
                      {isVisible ? (
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                        </svg>
                      ) : (
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                        </svg>
                      )}
                    </button>

                    {/* Copy */}
                    <button
                      onClick={() => copyKey(k.key)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-gray-200 hover:bg-[#2a2a2a] transition-colors"
                      title="Copy key"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
                      </svg>
                    </button>

                    {/* Test (Anthropic only for now) */}
                    {k.provider === 'anthropic' && (
                      <button
                        onClick={() => testKey(k)}
                        disabled={testing}
                        className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-500 hover:text-green-400 hover:bg-[#2a2a2a] transition-colors"
                        title="Test key"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                        </svg>
                      </button>
                    )}

                    {/* Delete */}
                    <button
                      onClick={() => deleteKey(k.id)}
                      className="w-8 h-8 flex items-center justify-center rounded-lg text-gray-600 hover:text-red-400 hover:bg-red-500/10 transition-colors"
                      title="Delete key"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-16 h-16 rounded-2xl bg-[#161618] border border-[#2a2a2a] flex items-center justify-center mb-4">
              <svg className="w-8 h-8 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 7a2 2 0 012 2m4 0a6 6 0 01-7.743 5.743L11 17H9v2H7v2H4a1 1 0 01-1-1v-2.586a1 1 0 01.293-.707l5.964-5.964A6 6 0 1121 9z" />
              </svg>
            </div>
            <p className="text-gray-500 text-sm">No API keys saved yet</p>
            <p className="text-gray-600 text-xs mt-1">Add your first key above to get started</p>
          </div>
        )}

        {/* Note */}
        <p className="text-xs text-gray-600 text-center pb-4">
          Keys are stored locally in your browser. They are never sent to any server except when used to call the AI API directly.
        </p>
      </div>
    </div>
  )
}
