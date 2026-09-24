'use client'

import MockupsEmbed from '@/components/MockupsEmbed'

export default function MockupsPage() {
  return (
    <div className="h-screen bg-[#0f0f0f] text-gray-100 flex flex-col overflow-hidden">
      <div className="h-12 bg-[#161618] border-b border-[#2a2a2a] flex items-center px-4 gap-2 shrink-0">
        <svg className="w-4 h-4 text-teal-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
        </svg>
        <span className="text-sm font-bold text-white">MockupGen</span>
        <a href="/projects" className="ml-auto text-xs text-gray-500 hover:text-gray-300 transition-colors">← Back to Pipeline</a>
      </div>
      <MockupsEmbed />
    </div>
  )
}
