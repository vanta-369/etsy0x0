import { NextRequest, NextResponse } from 'next/server'

export async function POST(req: NextRequest) {
  let browser = null
  try {
    const { title } = await req.json()
    if (!title) {
      return NextResponse.json({ error: 'Missing title' }, { status: 400 })
    }

    const puppeteer = await import('puppeteer')
    browser = await puppeteer.default.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
      ],
    })

    const page = await browser.newPage()

    // Set a real browser user agent + language
    await page.setUserAgent(
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
    )
    await page.setExtraHTTPHeaders({ 'Accept-Language': 'en-US,en;q=0.9' })

    // Navigate to Google Images — same URL user opens manually
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(title)}&udm=2&tbs=qdr:d&hl=en&gl=us`
    await page.goto(searchUrl, { waitUntil: 'networkidle2', timeout: 30000 })

    // Wait for image results to render
    await page.waitForSelector('img', { timeout: 10000 }).catch(() => {})

    // Get the full rendered text content of the page (what Ctrl+F searches)
    const count = await page.evaluate((searchTitle: string) => {
      const bodyText = document.body.innerText
      const lower = bodyText.toLowerCase()
      const needle = searchTitle.toLowerCase()
      let count = 0
      let idx = 0
      while ((idx = lower.indexOf(needle, idx)) !== -1) {
        count++
        idx += needle.length
      }
      return count
    }, title)

    await browser.close()
    browser = null

    return NextResponse.json({ count })
  } catch (err) {
    if (browser) {
      await browser.close().catch(() => {})
    }
    const msg = err instanceof Error ? err.message : 'Failed'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
