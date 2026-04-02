// components/generation/GenerationOptions.tsx
'use client'
import { Label } from '@/components/ui/label'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'

export interface GenerationValues {
  size: 512 | 1024 | 2048
  background: 'transparent' | 'white'
  padding: number
}

interface Props {
  values: GenerationValues
  onChange: (next: GenerationValues) => void
  onGenerate: () => void
  disabled: boolean
  selectedCount: number
}

const SIZE_OPTIONS = [
  { value: '512', label: '512 × 512 px' },
  { value: '1024', label: '1024 × 1024 px' },
  { value: '2048', label: '2048 × 2048 px' },
] as const

const PADDING_OPTIONS = [0, 5, 10, 15, 20] as const

export function GenerationOptions({ values, onChange, onGenerate, disabled, selectedCount }: Props) {
  return (
    <div className="bg-white border rounded-lg p-6 space-y-6">
      <h2 className="text-lg font-semibold text-gray-900">Generation Options</h2>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-6">
        <div className="space-y-2">
          <Label htmlFor="gen-size">Output size</Label>
          <Select
            value={String(values.size)}
            onValueChange={(v) => onChange({ ...values, size: Number(v) as 512 | 1024 | 2048 })}
            disabled={disabled}
          >
            <SelectTrigger id="gen-size" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SIZE_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="gen-bg">Background</Label>
          <Select
            value={values.background}
            onValueChange={(v) => onChange({ ...values, background: v as 'transparent' | 'white' })}
            disabled={disabled}
          >
            <SelectTrigger id="gen-bg" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="transparent">Transparent</SelectItem>
              <SelectItem value="white">White</SelectItem>
            </SelectContent>
          </Select>
        </div>

        <div className="space-y-2">
          <Label htmlFor="gen-padding">Padding</Label>
          <Select
            value={String(values.padding)}
            onValueChange={(v) => onChange({ ...values, padding: Number(v) })}
            disabled={disabled}
          >
            <SelectTrigger id="gen-padding" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {PADDING_OPTIONS.map((p) => (
                <SelectItem key={p} value={String(p)}>
                  {p === 0 ? 'No padding' : `${p}% per side`}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      <div className="flex items-center gap-4">
        <Button
          onClick={onGenerate}
          disabled={disabled || selectedCount === 0}
          className="min-w-[160px]"
        >
          {disabled ? 'Generating…' : `Generate ${selectedCount} PNG${selectedCount !== 1 ? 's' : ''}`}
        </Button>
        {selectedCount === 0 && (
          <p className="text-sm text-amber-600">No designs selected. Go back and select at least one.</p>
        )}
      </div>
    </div>
  )
}
