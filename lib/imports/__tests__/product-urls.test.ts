import { describe, expect, it } from 'vitest'
import * as XLSX from 'xlsx'
import { readFileSync } from 'node:fs'
import { pullImageFromCell, isProductPageUrl, titleFromImportRow } from '../product-urls'

describe('product import URLs', () => {
  it('uses the product title instead of the redirect path or shop name', () => {
    expect(titleFromImportRow(['https://www.google.com/goto?url=opaque', '4 hours ago', 'Brewers Victory Baseball Shirt', 'Shop'], ['link', 'time', 'Q6A6Dc', 'store'])).toBe('Brewers Victory Baseball Shirt')
    expect(titleFromImportRow(['Short title', 'A much longer seller name'], ['title', 'seller'])).toBe('Short title')
    expect(titleFromImportRow(['https://shop.test/product', '4 hours ago'])).toBeNull()
  })
  it('keeps Google destination redirects and rejects image and search links', () => {
    expect(isProductPageUrl('https://www.google.com/goto?url=CAESopaque')).toBe(true)
    expect(isProductPageUrl('https://www.google.com/search?q=shirts')).toBe(false)
    expect(isProductPageUrl('https://www.google.com/imgres?imgurl=https%3A%2F%2Fshop.test%2Fshirt.jpg')).toBe(false)
    expect(isProductPageUrl('https://shop.test/products/shirt')).toBe(true)
    const favicon = 'https://encrypted-tbn3.gstatic.com/faviconV2?url=https://shop.test'
    expect(pullImageFromCell(favicon)).toBeNull()
    expect(isProductPageUrl(favicon)).toBe(false)
    expect(pullImageFromCell('https://encrypted-tbn0.gstatic.com/images?q=tbn:abc&s=10')).toContain('/images?')
  })

  it('handles quoted CSV titles containing commas without separating image and link', () => {
    const csv = 'image,time,link,title\n"https://encrypted-tbn0.gstatic.com/images?q=abc","4 hours ago","https://www.google.com/goto?url=opaque","Shirt, hoodie"'
    const wb = XLSX.read(csv, { type: 'string', raw: true })
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 })
    expect(rows[1]).toHaveLength(4)
    expect(rows[1].find(isProductPageUrl)).toContain('/goto?')
    expect(rows[1].map(pullImageFromCell).filter(Boolean)).toHaveLength(1)
  })

  it.runIf(!!process.env.IMPORT_CSV)('imports every data row from the supplied CSV', () => {
    const wb = XLSX.read(readFileSync(process.env.IMPORT_CSV!), { type: 'buffer' })
    const rows = XLSX.utils.sheet_to_json<string[]>(wb.Sheets[wb.SheetNames[0]], { header: 1 }).slice(1)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      const cells = row.filter((c): c is string => typeof c === 'string')
      expect(cells.find(isProductPageUrl)).toContain('https://')
      expect(titleFromImportRow(row, ['bFtXbb src', 'wr8GYd', 'LGWUSd href', 'Q6A6Dc', 'YQ4gaf src', 'VYhLad'])).toBe(row[3])
      expect(cells.map(pullImageFromCell).filter(Boolean)).toHaveLength(1)
    }
    console.info(`Verified ${rows.length} CSV rows with product links and images`)
  })
})
