'use client'
import {
  useReactTable,
  getCoreRowModel,
  flexRender,
  type ColumnDef,
} from '@tanstack/react-table'
import { Checkbox } from '@/components/ui/checkbox'
import { Badge } from '@/components/ui/badge'
import type { Design } from '@/types'

interface Props {
  designs: Design[]
  onToggle: (id: string, selected: boolean) => void
}

export function DesignTable({ designs, onToggle }: Props) {
  const columns: ColumnDef<Design>[] = [
    {
      id: 'select',
      header: '',
      cell: ({ row }) => (
        <Checkbox
          checked={row.original.is_selected}
          disabled={row.original.status === 'failed'}
          onCheckedChange={checked => onToggle(row.original.id, !!checked)}
          aria-label={`Select design ${row.original.id}`}
        />
      ),
    },
    {
      accessorKey: 'preview_url',
      header: 'Preview',
      cell: ({ getValue }) => {
        const url = getValue<string | null>()
        return url ? (
          <img src={url} alt="Design preview" className="w-12 h-12 object-cover rounded" />
        ) : (
          <div className="w-12 h-12 bg-gray-100 rounded flex items-center justify-center text-gray-400 text-xs">
            None
          </div>
        )
      },
    },
    {
      accessorKey: 'original_url',
      header: 'URL',
      cell: ({ getValue }) => (
        <span className="text-xs text-gray-600 truncate max-w-xs block" title={getValue<string | null>() ?? ''}>
          {getValue<string | null>() ?? '—'}
        </span>
      ),
    },
    {
      accessorKey: 'status',
      header: 'Status',
      cell: ({ getValue }) => {
        const status = getValue<string>()
        const variant =
          status === 'failed' ? 'destructive' :
          status === 'loaded' ? 'default' : 'secondary'
        return <Badge variant={variant}>{status}</Badge>
      },
    },
    {
      accessorKey: 'error_message',
      header: 'Error',
      cell: ({ getValue }) => {
        const msg = getValue<string | null>()
        return msg ? (
          <span className="text-xs text-red-600" title={msg}>{msg.slice(0, 60)}{msg.length > 60 ? '…' : ''}</span>
        ) : null
      },
    },
  ]

  const table = useReactTable({
    data: designs,
    columns,
    getCoreRowModel: getCoreRowModel(),
  })

  if (designs.length === 0) {
    return (
      <div className="border rounded-lg py-12 text-center text-gray-400">
        No designs yet. Upload an Excel file or PNG above.
      </div>
    )
  }

  return (
    <div className="border rounded-lg overflow-hidden">
      <table className="w-full text-sm">
        <thead className="bg-gray-50 border-b">
          {table.getHeaderGroups().map(hg => (
            <tr key={hg.id}>
              {hg.headers.map(h => (
                <th key={h.id} className="px-4 py-3 text-left font-medium text-gray-600">
                  {flexRender(h.column.columnDef.header, h.getContext())}
                </th>
              ))}
            </tr>
          ))}
        </thead>
        <tbody className="divide-y">
          {table.getRowModel().rows.map(row => (
            <tr
              key={row.id}
              className={row.original.is_selected ? 'bg-blue-50' : 'bg-white hover:bg-gray-50'}
            >
              {row.getVisibleCells().map(cell => (
                <td key={cell.id} className="px-4 py-3">
                  {flexRender(cell.column.columnDef.cell, cell.getContext())}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
