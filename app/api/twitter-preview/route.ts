import { NextRequest, NextResponse } from 'next/server'

// Pulls tweet metadata from Twitter's public syndication endpoint.
// This is the same endpoint embedded tweets use — it accepts a loose token
// and returns JSON with media URLs, like count, created_at, etc.

const SYNDICATION = 'https://cdn.syndication.twimg.com/tweet-result'

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'

function extractTweetId(url: string): string | null {
  // Matches /status/12345 on twitter.com or x.com
  const m = url.match(/(?:twitter\.com|x\.com)\/[^/]+\/status(?:es)?\/(\d+)/i)
  return m ? m[1] : null
}

interface TweetMedia {
  type?: string
  media_url_https?: string
  url?: string
}

interface TweetResponse {
  __typename?: string
  created_at?: string
  favorite_count?: number
  view_count_info?: { count?: string }
  views?: { count?: string }
  user?: { screen_name?: string; name?: string; profile_image_url_https?: string }
  mediaDetails?: TweetMedia[]
  photos?: { url?: string }[]
  text?: string
  parent?: TweetResponse
  quoted_tweet?: TweetResponse
}

// Walks the tweet, its quoted tweet, and its parent (recursively) — returns
// the first media URL found anywhere in the tree.
function findAnyMedia(t: TweetResponse | undefined | null, seen = new Set<TweetResponse>()): string | null {
  if (!t || seen.has(t)) return null
  seen.add(t)
  const direct = t.mediaDetails?.find(m => m.media_url_https)?.media_url_https
  if (direct) return direct
  if (t.photos?.[0]?.url) return t.photos[0].url
  return findAnyMedia(t.quoted_tweet, seen) ?? findAnyMedia(t.parent, seen)
}

export async function POST(req: NextRequest) {
  try {
    const { url } = await req.json()
    if (!url || typeof url !== 'string') {
      return NextResponse.json({ error: 'Missing url' }, { status: 400 })
    }

    const id = extractTweetId(url)
    if (!id) {
      return NextResponse.json({ error: 'Not a tweet URL' }, { status: 400 })
    }

    const res = await fetch(`${SYNDICATION}?id=${id}&lang=en&token=${id.slice(-4)}`, {
      headers: { 'User-Agent': UA, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000),
    })

    if (!res.ok) {
      return NextResponse.json({ error: `HTTP ${res.status}` }, { status: 502 })
    }

    const data = (await res.json()) as TweetResponse

    // Walk the full tweet tree (own media → quotes → parent thread) and
    // return the first image found. Tweets that reply to a tweet that
    // has an image somewhere up the chain will resolve to that image.
    // If no image exists anywhere, return null and the client renders a
    // neutral "no preview" placeholder.
    const imageUrl: string | null = findAnyMedia(data)

    return NextResponse.json({
      imageUrl,
      authorName: data.user?.name ?? null,
      authorHandle: data.user?.screen_name ?? null,
      text: data.text ?? null,
      createdAt: data.created_at ?? null,
      likeCount: data.favorite_count ?? null,
      viewCount: data.view_count_info?.count ?? data.views?.count ?? null,
    })
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Twitter preview failed'
    return NextResponse.json({ error: msg }, { status: 500 })
  }
}
