'use client'
import { useState, useCallback } from 'react'
import { useParams } from 'next/navigation'
import { useDropzone } from 'react-dropzone'
import { useDesigns } from '@/hooks/useDesigns'
import { DesignTable } from '@/components/designs/DesignTable'
import { SelectionBar } from '@/components/designs/SelectionBar'

export default function DesignsPage() {
  const { id: projectId } = useParams<{ id: string }>()
  const { designs, loading, error, refresh, toggleSelection } = useDesigns(projectId)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)

  const selectedCount = designs.filter(d => d.is_selected).length

  const handleExcelDrop = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setUploading(true)
    setUploadError(null)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('project_id', projectId)
    const res = await fetch('/api/excel/upload', { method: 'POST', body: fd })
    setUploading(false)
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      setUploadError(data.error ?? 'Upload failed')
      return
    }
    await refresh()
  }, [projectId, refresh])

  const handlePngDrop = useCallback(async (files: File[]) => {
    const file = files[0]
    if (!file) return
    setUploading(true)
    setUploadError(null)
    const fd = new FormData()
    fd.append('file', file)
    fd.append('project_id', projectId)
    const res = await fetch('/api/designs/upload-png', { method: 'POST', body: fd })
    setUploading(false)
    if (!res.ok) {
      const data = await res.json().catch(() => ({}))
      setUploadError(data.error ?? 'Upload failed')
      return
    }
    await refresh()
  }, [projectId, refresh])

  const {
    getRootProps: getExcelProps,
    getInputProps: getExcelInput,
    isDragActive: isExcelActive,
  } = useDropzone({
    onDrop: handleExcelDrop,
    accept: { 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': ['.xlsx'] },
    maxFiles: 1,
    disabled: uploading,
  })

  const {
    getRootProps: getPngProps,
    getInputProps: getPngInput,
    isDragActive: isPngActive,
  } = useDropzone({
    onDrop: handlePngDrop,
    accept: { 'image/png': ['.png'] },
    maxFiles: 1,
    disabled: uploading,
  })

  return (
    <div className="space-y-6 pb-24">
      <h1 className="text-2xl font-bold">Import Designs</h1>

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        <div
          {...getExcelProps()}
          className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
            uploading ? 'opacity-50 cursor-not-allowed' :
            isExcelActive ? 'border-blue-400 bg-blue-50' :
            'border-gray-300 hover:border-gray-400'
          }`}
        >
          <input {...getExcelInput()} />
          <p className="font-medium text-gray-700">Upload Excel (.xlsx)</p>
          <p className="text-sm text-gray-400 mt-1">Extracts image URLs from all cells</p>
        </div>

        <div
          {...getPngProps()}
          className={`border-2 border-dashed rounded-lg p-8 text-center cursor-pointer transition-colors ${
            uploading ? 'opacity-50 cursor-not-allowed' :
            isPngActive ? 'border-blue-400 bg-blue-50' :
            'border-gray-300 hover:border-gray-400'
          }`}
        >
          <input {...getPngInput()} />
          <p className="font-medium text-gray-700">Upload PNG directly</p>
          <p className="text-sm text-gray-400 mt-1">Single PNG file, max 10MB</p>
        </div>
      </div>

      {uploading && (
        <p className="text-sm text-gray-500 animate-pulse">Processing upload...</p>
      )}
      {uploadError && (
        <p className="text-sm text-red-600" role="alert">{uploadError}</p>
      )}
      {error && (
        <p className="text-sm text-red-600" role="alert">{error}</p>
      )}

      {loading ? (
        <div className="border rounded-lg py-12 text-center text-gray-400">
          Loading designs...
        </div>
      ) : (
        <DesignTable designs={designs} onToggle={toggleSelection} />
      )}

      <SelectionBar projectId={projectId} selectedCount={selectedCount} />
    </div>
  )
}
