import { getAuthUser } from '@/lib/auth/get-user'
import { redirect } from 'next/navigation'
import { Toaster } from '@/components/ui/sonner'

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  try {
    await getAuthUser()
  } catch {
    redirect('/login')
  }

  return (
    <div className="min-h-screen bg-[#0f0f0f] text-gray-100">
      <main>{children}</main>
      <Toaster theme="dark" />
    </div>
  )
}
