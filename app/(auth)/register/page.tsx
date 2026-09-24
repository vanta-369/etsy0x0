// app/(auth)/register/page.tsx
'use client'
import { useState } from 'react'
import { createClient } from '@/lib/supabase/client'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import Link from 'next/link'

export default function RegisterPage() {
  const supabase = createClient()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  async function handleSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault()
    setError(null)
    // Read straight from the form DOM — browser autofill doesn't always fire
    // React's onChange, so React state can lag behind what the user actually
    // sees in the field. The DOM is the source of truth at submit time.
    const fd = new FormData(e.currentTarget)
    const submittedEmail = String(fd.get('email') ?? '').trim()
    const submittedPassword = String(fd.get('password') ?? '')
    if (!submittedEmail || submittedPassword.length < 6) {
      setError('Email is required and password must be at least 6 characters.')
      return
    }
    setLoading(true)
    const { error } = await supabase.auth.signUp({
      email: submittedEmail,
      password: submittedPassword,
    })
    if (error) { setLoading(false); setError(error.message); return }
    // Hard navigation so the new auth cookies are included in the next request.
    window.location.assign('/projects')
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Create your ETSYcratch account</CardTitle>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input id="email" name="email" type="email" value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input id="password" name="password" type="password" value={password} onChange={e => setPassword(e.target.value)} minLength={6} required autoComplete="new-password" />
          </div>
          {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
          <Button type="submit" className="w-full" disabled={loading}>
            {loading ? 'Creating account...' : 'Create account'}
          </Button>
          <p className="text-sm text-center text-gray-600">
            Have an account? <Link href="/login" className="underline hover:text-gray-900">Sign in</Link>
          </p>
        </form>
      </CardContent>
    </Card>
  )
}
