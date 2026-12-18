/**
 * T01 gates: URL classification (the handle platforms × homepage / channel /
 * content), the six-platform extension in the block at the end of the file,
 * path resolution for the data+media trees, and the tolerant payload mappers.
 *
 * These are the fixtures the module treats as "unknown shape": empty objects,
 * missing fields and malformed arrays must answer `null`, never `0` or `''`.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { join } from 'node:path'
import { detectInputKind, parseRivalIdentity, rivalIdentityValue, rivalProfileUrl } from './rival-identity.js'
import {
  isEmptyPayload,
  mapRivalPosts,
  mapRivalUser,
  normalizeRivalPost,
  parsePostedAt,
  unwrapRivalPostRows,
} from './rival-parsers.js'
import { hashId, rivalMediaFilename, rivalMediaSubpath, rivalMediaUrl, resolveRivalPaths } from './rival-paths.js'
import {
  BACKOFF_MINUTES,
  CLOUD_RIVAL_PLATFORMS,
  LIMIT_CALLS_PER_ACCOUNT_CYCLE,
  REFRESH_INTERVAL_CHOICES,
  RIVAL_PLATFORMS,
} from './constants.js'

describe('rival-identity: homepage URLs of all four platforms', () => {
  const cases = [
    ['https://www.tiktok.com/@foo', 'tiktok', '@foo', 'username'],
    ['https://www.youtube.com/@foo', 'youtube', '@foo', 'handle-unverified'],
    ['https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv', 'youtube', 'UCabcdefghijklmnopqrstuv', 'channel_id'],
    ['https://www.youtube.com/c/foo', 'youtube', '@foo', 'handle-unverified'],
    ['https://www.youtube.com/user/foo', 'youtube', '@foo', 'handle-unverified'],
    ['https://www.instagram.com/foo/', 'instagram', '@foo', 'username'],
    ['https://x.com/foo', 'x', '@foo', 'username'],
    ['https://twitter.com/foo', 'x', '@foo', 'username'],
  ]

  for (const [url, platform, externalId, kind] of cases) {
    it(`classifies ${url}`, () => {
      const result = detectInputKind(url)
      assert.equal(result.kind, 'account')
      assert.equal(result.platform, platform)
      assert.equal(result.identity.external_id, externalId)
      assert.equal(result.identity.external_id_kind, kind)
      assert.ok(result.identity.profile_url.startsWith('http'))
    })
  }

  it('stores one identity whether or not the pasted handle carries an @', () => {
    // Regression (requirement 3): instagram/x stored the bare name while
    // tiktok/youtube stored `@name`, so `x.com/@bar` and `x.com/bar` produced
    // two rows for one account. One stored form is written for all four now.
    const withAt = detectInputKind('https://x.com/@bar')
    const withoutAt = detectInputKind('https://x.com/bar')
    assert.equal(withAt.kind, 'account')
    assert.equal(withoutAt.kind, 'account')
    assert.equal(withAt.identity.external_id, '@bar')
    assert.equal(withAt.identity.external_id, withoutAt.identity.external_id)
    assert.equal(
      detectInputKind('https://www.instagram.com/@bar').identity.external_id,
      detectInputKind('https://www.instagram.com/bar').identity.external_id,
    )
    // Idempotent: the prefixed form is already canonical, so re-normalizing a
    // stored value cannot produce `@@bar`.
    assert.equal(detectInputKind('https://x.com/@@bar').identity.external_id, '@bar')
  })

  it('marks a YouTube @handle unverified and a /channel/UC form verified', () => {
    assert.equal(parseRivalIdentity('https://www.youtube.com/@foo').external_id_kind, 'handle-unverified')
    assert.equal(
      parseRivalIdentity('https://www.youtube.com/channel/UCabcdefghijklmnopqrstuv').external_id_kind,
      'channel_id',
    )
  })
})

describe('rival-identity: content URLs stay with the existing pipeline', () => {
  const contentUrls = [
    'https://www.tiktok.com/@foo/video/7321234567890123456',
    'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
    'https://youtu.be/dQw4w9WgXcQ',
    'https://www.youtube.com/shorts/dQw4w9WgXcQ',
    'https://www.instagram.com/reel/CxYz123ab/',
    'https://www.instagram.com/p/CxYz123ab/',
    'https://x.com/foo/status/1234567890123456789',
  ]

  for (const url of contentUrls) {
    it(`returns content for ${url}`, () => {
      assert.equal(detectInputKind(url).kind, 'content')
      assert.equal(parseRivalIdentity(url), null)
    })
  }

  it('returns unknown (not content) for an unparseable value', () => {
    assert.equal(detectInputKind('').kind, 'unknown')
    assert.equal(detectInputKind('not a url').kind, 'unknown')
    assert.equal(detectInputKind('ftp://x.com/foo').kind, 'unknown')
  })

  it('rejects reserved Youtube pages instead of reading them as handles', () => {
    assert.equal(detectInputKind('https://www.youtube.com/feed/subscriptions').kind, 'content')
    assert.equal(detectInputKind('https://www.youtube.com/results?search_query=x').kind, 'content')
  })

  it('never reads a youtu.be short link as a profile', () => {
    // Regression: `youtu.be/<code>` has one path segment, so the legacy
    // `youtube.com/<name>` branch used to claim it as a handle.
    assert.equal(detectInputKind('https://youtu.be/dQw4w9WgXcQ').kind, 'content')
    assert.equal(detectInputKind('https://youtu.be/dQw4w9WgXcQ').identity, undefined)
  })

  it('accepts a legacy youtube.com/<name> custom URL', () => {
    const result = detectInputKind('https://www.youtube.com/somecreator')
    assert.equal(result.kind, 'account')
    assert.equal(result.identity.external_id_kind, 'handle-unverified')
  })

  it('refuses a host outside the four platforms instead of calling it content', () => {
    // Regression (requirement 2): facebook/threads/any other domain used to fall
    // through to `kind: 'content'`, so the refusal was never reached and the
    // content import was attempted for a link this pipeline has no parser for.
    for (const url of [
      'https://www.facebook.com/somepage',
      'https://fb.watch/abc123/',
      'https://www.threads.net/@someone',
      'https://www.threads.com/@someone',
      'https://example.com/@someone',
    ]) {
      const result = detectInputKind(url)
      assert.equal(result.kind, 'unknown', url)
      // The refusal carries no locale key of its own: `classifyInput` turns an
      // `unknown` into a 400 and the dialog renders that error's `body.error`,
      // so a key returned here could never be read. This asserts the value stays
      // empty rather than that a key was renamed.
      assert.equal(result.hint_key, undefined, url)
      assert.equal(parseRivalIdentity(url), null, url)
    }
  })

  it('still sends the four platforms\u2019 content links to the existing pipeline', () => {
    for (const url of [
      'https://www.tiktok.com/@foo/video/7321234567890123456',
      'https://www.instagram.com/reel/CxYz123ab/',
      'https://x.com/foo/status/1700000000000000000',
      'https://twitter.com/foo/status/1700000000000000000',
    ]) {
      const result = detectInputKind(url)
      assert.equal(result.kind, 'content', url)
      assert.notEqual(result.platform, 'unknown', url)
    }
  })
})

describe('rival-identity: identity value and profile url', () => {
  it('prefers the canonical id once a refresh has proven it', () => {
    assert.equal(rivalIdentityValue({ external_id: '@foo' }), '@foo')
    assert.equal(
      rivalIdentityValue({ external_id: '@foo', external_id_canonical: 'UCabcdefghijklmnopqrstuv' }),
      'UCabcdefghijklmnopqrstuv',
    )
    assert.equal(rivalIdentityValue({ external_id_canonical: '   ' }), '')
  })

  it('rebuilds a profile url from the platform when none was stored', () => {
    assert.equal(
      rivalProfileUrl({ platform: 'youtube', external_id: '@foo' }),
      'https://www.youtube.com/@foo',
    )
    assert.equal(rivalProfileUrl({ platform: 'youtube', external_id: '' }), '')
  })
})

describe('rival-paths: data and media trees', () => {
  const paths = resolveRivalPaths({ paths: { dir: '/tmp/home/omnimux/inspirations', mediaDir: '/tmp/home/omnimux/inspirations/media' } })

  it('keeps rival data under the inspirations data root', () => {
    assert.equal(paths.dir, '/tmp/home/omnimux/inspirations/rival-accounts')
    assert.equal(paths.accountsFile, '/tmp/home/omnimux/inspirations/rival-accounts/accounts.json')
    assert.equal(paths.postsDir, '/tmp/home/omnimux/inspirations/rival-accounts/posts')
  })

  it('places media inside the existing mediaDir so the shipped stream route serves it', () => {
    assert.equal(paths.mediaDir, join('/tmp/home/omnimux/inspirations/media', 'rival-accounts'))
    assert.ok(paths.coversDir.startsWith('/tmp/home/omnimux/inspirations/media/'))
    assert.equal(rivalMediaSubpath('covers', 'rival-abc.jpg'), 'rival-accounts/covers/rival-abc.jpg')
    assert.equal(
      rivalMediaUrl('covers', 'rival-abc.jpg'),
      '/omnimux/inspiration/local/media/rival-accounts/covers/rival-abc.jpg',
    )
  })

  it('never lets a crafted filename climb out of the media root', () => {
    assert.equal(rivalMediaUrl('covers', '../../etc/passwd'), '')
    assert.equal(rivalMediaUrl('videos', 'a/b.mp4'), '/omnimux/inspiration/local/media/rival-accounts/videos/b.mp4')
  })

  it('derives a stable per-post filename so a second click reuses the file', () => {
    const first = rivalMediaFilename('7321234567890123456')
    assert.equal(first, rivalMediaFilename('7321234567890123456'))
    assert.match(first, /^rival-[0-9a-f]{8}\.jpg$/)
    assert.equal(hashId('7321234567890123456'), hashId('7321234567890123456'))
  })
})

describe('rival-parsers: tolerant extraction never invents values', () => {
  it('answers null for an empty object', () => {
    const post = normalizeRivalPost({}, { platform: 'tiktok' })
    assert.equal(post, null)
  })

  it('answers null for a row with no id, and for a non-object row', () => {
    assert.equal(normalizeRivalPost({ title: 'x' }, { platform: 'tiktok' }), null)
    assert.equal(normalizeRivalPost(null, { platform: 'tiktok' }), null)
    assert.equal(normalizeRivalPost([], { platform: 'tiktok' }), null)
  })

  it('keeps a real 0 distinct from an unknown count', () => {
    const zero = normalizeRivalPost({ id: 'a', view_count: 0 }, { platform: 'tiktok' })
    assert.equal(zero.stats.views, 0)
    const unknown = normalizeRivalPost({ id: 'b' }, { platform: 'tiktok' })
    assert.equal(unknown.stats.views, null)
    assert.equal(unknown.stats.likes, null)
  })

  it('accepts stringified counters but refuses objects', () => {
    const post = normalizeRivalPost({ id: 'a', play_count: '12,345', digg_count: { n: 1 } }, { platform: 'tiktok' })
    assert.equal(post.stats.views, 12345)
    assert.equal(post.stats.likes, null)
  })

  it('reports the key that fired, and null for a miss', () => {
    const post = normalizeRivalPost({ id: 'a', play_count: 5 }, { platform: 'tiktok' })
    assert.equal(post.field_probe.views, 'play_count')
    assert.equal(post.field_probe.likes, null)
    assert.equal(post.field_probe.id, 'id')
  })

  it('reads only http(s) media urls', () => {
    const post = normalizeRivalPost(
      { id: 'a', cover_url: 'file:///etc/passwd', video_url: 'javascript:alert(1)' },
      { platform: 'tiktok' },
    )
    assert.equal(post.cover_url, '')
    assert.equal(post.video_url, '')
  })

  it('parses seconds, milliseconds and ISO timestamps, and refuses nonsense', () => {
    assert.equal(parsePostedAt(1_700_000_000), '2023-11-14T22:13:20.000Z')
    assert.equal(parsePostedAt(1_700_000_000_000), '2023-11-14T22:13:20.000Z')
    assert.equal(parsePostedAt('2023-11-14T22:13:20.000Z'), '2023-11-14T22:13:20.000Z')
    assert.equal(parsePostedAt('2023-11-14'), '2023-11-14T00:00:00.000Z')
    assert.equal(parsePostedAt(0), null)
    assert.equal(parsePostedAt(''), null)
    assert.equal(parsePostedAt('yesterday-ish'), null)
    assert.equal(parsePostedAt(null), null)
  })

  it('synthesizes a post url only from a well-formed platform id', () => {
    assert.equal(
      normalizeRivalPost({ id: '7321234567890123456' }, { platform: 'tiktok' }).url,
      'https://www.tiktok.com/video/7321234567890123456',
    )
    assert.equal(normalizeRivalPost({ id: 'dQw4w9WgXcQ' }, { platform: 'youtube' }).url, 'https://www.youtube.com/watch?v=dQw4w9WgXcQ')
    assert.equal(normalizeRivalPost({ id: 'junk-id' }, { platform: 'tiktok' }).url, '')
    assert.equal(normalizeRivalPost({ id: 'p1' }, { platform: 'facebook' }).url, '')
    // An explicit permalink always wins over the synthesized one.
    assert.equal(
      normalizeRivalPost({ id: '7321234567890123456', url: 'https://vm.tiktok.com/x/' }, { platform: 'tiktok' }).url,
      'https://vm.tiktok.com/x/',
    )
  })

  it('leaves posted_at null instead of inventing "now"', () => {
    const post = normalizeRivalPost({ id: 'a' }, { platform: 'tiktok' })
    assert.equal(post.posted_at, null)
  })
})

/**
 * #3428: the gateway answers with the platform's own envelope, so media and
 * statistics live one level down. These fixtures are the observed TikHub shapes
 * (`tiktok-posts` aweme item, `x-posts` tweet item) that used to normalize to an
 * empty media card; the flat candidates keep precedence, nested containers only
 * fill what they missed.
 */
describe('rival-parsers: nested media/statistics of the platform envelope (#3428)', () => {
  const TIKTOK_AWEME = {
    aweme_id: '7321234567890123456',
    desc: 'nested cover test',
    create_time: 1_700_000_000,
    share_url: 'https://www.tiktok.com/@alice/video/7321234567890123456',
    aweme_type: 0,
    video: {
      cover: { url_list: ['https://p16-sign.example.com/cover.jpg?x=1'] },
      origin_cover: { url_list: ['https://p16-sign.example.com/origin.jpg'] },
      play_addr: { url_list: ['https://v16-webapp.example.com/play.mp4'] },
      duration: 15_000,
      width: 720,
      height: 1280,
    },
    statistics: { play_count: 12_345, digg_count: 678, comment_count: 90, share_count: 12, collect_count: 34 },
  }
  const withPost = (extra) => Object.assign({}, TIKTOK_AWEME, extra)

  it('reads TikTok video cover/play_addr/duration/statistics (A1)', () => {
    const post = normalizeRivalPost(TIKTOK_AWEME, { platform: 'tiktok' })
    assert.equal(post.cover_url, 'https://p16-sign.example.com/cover.jpg?x=1')
    assert.equal(post.video_url, 'https://v16-webapp.example.com/play.mp4')
    assert.equal(post.duration, 15, 'video.duration is milliseconds, the post shape is seconds')
    assert.equal(post.ratio, 720 / 1280)
    assert.equal(post.type, 'video')
    assert.deepEqual(post.stats, {
      views: 12_345,
      likes: 678,
      comments: 90,
      shares: 12,
      saves: 34,
    })
    assert.equal(post.field_probe.cover_url, 'video.cover.url_list')
    assert.equal(post.field_probe.video_url, 'video.play_addr.url_list')
    assert.equal(post.field_probe.duration, 'video.duration')
    assert.equal(post.field_probe.views, 'statistics.play_count')
    assert.equal(post.field_probe.likes, 'statistics.digg_count')
  })

  it('keeps a nested zero view count as a real 0 (A1)', () => {
    const post = normalizeRivalPost(
      withPost({ statistics: { play_count: 0, digg_count: 0 } }),
      { platform: 'tiktok' },
    )
    assert.equal(post.stats.views, 0)
    assert.equal(post.stats.likes, 0)
  })

  it('reads a TikTok image post from image_post_info (A2)', () => {
    const post = normalizeRivalPost({
      aweme_id: '7360000000000000000',
      desc: 'photo set',
      create_time: 1_700_000_000,
      aweme_type: 68,
      image_post_info: {
        images: [
          { display_image: { url_list: ['https://p16-sign.example.com/1.jpg'] } },
          { display_image: { url_list: ['https://p16-sign.example.com/2.jpg'] } },
        ],
      },
    }, { platform: 'tiktok' })
    assert.equal(post.type, 'image')
    assert.equal(post.cover_url, 'https://p16-sign.example.com/1.jpg')
    assert.equal(post.video_url, '')
  })

  it('reads X media: poster cover, best mp4 variant, duration and ratio (A3)', () => {
    const post = normalizeRivalPost({
      tweet_id: '2112335003086643577',
      text: 'video tweet',
      created_at: '2026-10-19T10:00:00.000Z',
      views: 6378,
      media: [{
        media_url_https: 'https://pbs.twimg.com/media/poster.jpg',
        preview_image_url: 'https://pbs.twimg.com/media/poster.jpg',
        original_info: { width: 1280, height: 720 },
        video_info: {
          duration_millis: 8000,
          variants: [
            { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/x.m3u8' },
            { content_type: 'video/mp4', bitrate: 832_000, url: 'https://video.twimg.com/x-832.mp4' },
            { content_type: 'video/mp4', bitrate: 2_176_000, url: 'https://video.twimg.com/x-2176.mp4' },
          ],
        },
      }],
    }, { platform: 'x' })
    assert.equal(post.cover_url, 'https://pbs.twimg.com/media/poster.jpg')
    assert.equal(post.video_url, 'https://video.twimg.com/x-2176.mp4', 'the highest-bitrate mp4 wins')
    assert.equal(post.duration, 8)
    assert.equal(post.ratio, 16 / 9)
    assert.equal(post.type, 'video')
    assert.equal(post.stats.views, 6378, 'the flat X view counter still wins')
    assert.equal(post.field_probe.cover_url, 'media[0].media_url_https')
    assert.equal(post.field_probe.video_url, 'media[].video_info.variants')
  })

  it('reads X image-only media as an image post (A3)', () => {
    const post = normalizeRivalPost({
      tweet_id: '2112335003086643577',
      text: 'photo tweet',
      media: [{ media_url_https: 'https://pbs.twimg.com/media/photo.jpg', original_info: { width: 1200, height: 800 } }],
    }, { platform: 'x' })
    assert.equal(post.type, 'image')
    assert.equal(post.cover_url, 'https://pbs.twimg.com/media/photo.jpg')
    assert.equal(post.video_url, '')
    assert.equal(post.ratio, 1200 / 800)
  })

  it('keeps a flat hoisted field ahead of the nested one (A4)', () => {
    const post = normalizeRivalPost({
      id: 'a',
      cover_url: 'https://flat.example.com/cover.jpg',
      play_count: 9,
      video: {
        cover: { url_list: ['https://nested.example.com/cover.jpg'] },
        play_addr: { url_list: ['https://nested.example.com/play.mp4'] },
      },
      statistics: { play_count: 1, digg_count: 2 },
    }, { platform: 'tiktok' })
    assert.equal(post.cover_url, 'https://flat.example.com/cover.jpg')
    assert.equal(post.video_url, 'https://nested.example.com/play.mp4', 'a field the flat probe missed still fills')
    assert.equal(post.stats.views, 9, 'the flat probe keeps precedence')
    assert.equal(post.field_probe.cover_url, 'cover_url')
    assert.equal(post.field_probe.views, 'play_count')
  })

  it('does not invent media for a row without nested containers (A5)', () => {
    const post = normalizeRivalPost({ id: 'a' }, { platform: 'tiktok' })
    assert.equal(post.cover_url, '')
    assert.equal(post.video_url, '')
    assert.equal(post.ratio, null)
    assert.equal(post.type, 'text')
    assert.deepEqual(post.stats, { views: null, likes: null, comments: null, shares: null, saves: null })
  })

  it('refuses non-http(s) urls inside nested containers (A5)', () => {
    const post = normalizeRivalPost({
      aweme_id: '7321234567890123456',
      video: {
        cover: { url_list: ['javascript:alert(1)', 'file:///etc/passwd'] },
        play_addr: { url_list: ['javascript:alert(1)'] },
      },
    }, { platform: 'tiktok' })
    assert.equal(post.cover_url, '')
    assert.equal(post.video_url, '')
  })

  it('applies the millisecond conversion only to TikTok (A6)', () => {
    for (const platform of ['instagram', 'youtube', 'x']) {
      const post = normalizeRivalPost({ id: 'a', video: { duration: 15 } }, { platform })
      assert.equal(post.duration, 15, `${platform} stores seconds, not milliseconds`)
      assert.equal(post.field_probe.duration, 'video.duration')
    }
    const tiktok = normalizeRivalPost({ aweme_id: '7321234567890123456', video: { duration: 15_000 } }, { platform: 'tiktok' })
    assert.equal(tiktok.duration, 15)
  })

  it('judges flat precedence on the derived cover, not only the singular field (A7)', () => {
    const post = normalizeRivalPost({
      tweet_id: '2112335003086643577',
      images: [{ url: 'https://flat.example.com/flat.jpg' }],
      media: [{ media_url_https: 'https://nested.example.com/nested.jpg' }],
    }, { platform: 'x' })
    assert.equal(post.cover_url, 'https://flat.example.com/flat.jpg')
    assert.equal(post.field_probe.cover_url, null, 'the cover came from the flat images list, no nested source fired')
  })

  it('ranks bitrate-free variants by the resolution in the URL', () => {
    const post = normalizeRivalPost({
      tweet_id: '2112335003086643577',
      media: [{
        video_info: {
          variants: [
            { url: 'https://video.twimg.com/ext/640x360/low.mp4' },
            { url: 'https://video.twimg.com/ext/1280x720/high.mp4' },
          ],
        },
      }],
    }, { platform: 'x' })
    assert.equal(post.video_url, 'https://video.twimg.com/ext/1280x720/high.mp4')
  })
})

describe('rival-parsers: list unwrapping is bounded', () => {
  it('reads the known containers', () => {
    assert.equal(unwrapRivalPostRows({ items: [{ id: 1 }] }).length, 1)
    assert.equal(unwrapRivalPostRows({ aweme_list: [{ aweme_id: '1' }] }).length, 1)
    assert.equal(unwrapRivalPostRows({ data: { items: [{ id: 1 }, { id: 2 }] } }).length, 2)
    assert.equal(unwrapRivalPostRows({ edges: [{ node: { id: 'a' } }] }).length, 1)
  })

  it('does not mistake an unrelated array for the post list', () => {
    assert.deepEqual(unwrapRivalPostRows({ hashtags: ['a', 'b'] }), [])
    assert.deepEqual(unwrapRivalPostRows({}), [])
    assert.deepEqual(unwrapRivalPostRows(null), [])
  })

  it('treats a malformed array as no rows', () => {
    assert.deepEqual(unwrapRivalPostRows({ items: [null, 3, 'x'] }), [])
  })

  it('reaches a nested list instead of reading its wrapper as one row', () => {
    // Regression: `rowsOf` used to accept any non-empty object as a single row,
    // so `{ data: { items: [...] } }` produced one id-less row and the refresh
    // stored nothing at all.
    const rows = unwrapRivalPostRows({ data: { items: [{ id: 'a' }, { id: 'b' }] } })
    assert.equal(rows.length, 2)
    assert.equal(rows[0].id, 'a')
    assert.deepEqual(unwrapRivalPostRows({ result: { aweme_list: [{ aweme_id: 'x' }] } }), [{ aweme_id: 'x' }])
  })
})

describe('rival-parsers: user mapping', () => {
  it('maps a flat account answer and probes each key', () => {
    const { profile, field_probe } = mapRivalUser({
      nickname: 'Foo',
      follower_count: 1234,
      avatar_url: 'https://cdn.example.com/a.jpg',
      subscriber_count: 9,
    })
    assert.equal(profile.nickname, 'Foo')
    assert.equal(profile.followers, 1234)
    assert.equal(profile.avatar_url, 'https://cdn.example.com/a.jpg')
    assert.equal(field_probe.followers, 'follower_count')
  })

  it('unwraps a nested user layer without inventing values', () => {
    const { profile } = mapRivalUser({ data: { user: { name: 'Bar', fans: '7' } } })
    assert.equal(profile.nickname, 'Bar')
    assert.equal(profile.followers, 7)
    assert.equal(profile.bio, '')
    assert.equal(profile.posts_count, null)
  })

  it('extracts a canonical channel id only when it has the UC shape', () => {
    assert.equal(
      mapRivalUser({ channel_id: 'UCabcdefghijklmnopqrstuv' }).profile.external_id_canonical,
      'UCabcdefghijklmnopqrstuv',
    )
    assert.equal(mapRivalUser({ channel_id: '@foo' }).profile.external_id_canonical, null)
    assert.equal(mapRivalUser({}).profile.external_id_canonical, null)
  })

  it('tolerates an empty answer', () => {
    const { profile } = mapRivalUser({})
    assert.equal(profile.nickname, '')
    assert.equal(profile.followers, null)
  })
})

describe('rival-parsers: fixed TikTok userInfo profile', () => {
  const fixture = {
    userInfo: {
      user: { nickname: 'Fixture Creator', signature: 'Fixture biography', avatarLarger: 'https://example.com/avatar.jpg' },
      stats: { followerCount: 0, videoCount: 2 },
    },
  }
  const map = (data) => mapRivalUser(data, { platform: 'tiktok' })

  it('consumes the five observed leaves from user and its sibling stats', () => {
    const mapped = map(fixture)
    assert.equal(mapped.recognized, true)
    assert.deepEqual(mapped.profile, {
      nickname: 'Fixture Creator', bio: 'Fixture biography', avatar_url: 'https://example.com/avatar.jpg',
      followers: 0, posts_count: 2, external_id_canonical: null,
    })
    assert.deepEqual(mapped.field_probe, {
      nickname: 'userInfo.user.nickname', bio: 'userInfo.user.signature', avatar_url: 'userInfo.user.avatarLarger',
      followers: 'userInfo.stats.followerCount', posts_count: 'userInfo.stats.videoCount', external_id_canonical: null,
    })
  })

  for (const platform of [undefined, 'x', 'instagram', 'youtube']) {
    it(`does not enable the wrapper for ${platform || 'an unspecified platform'}`, () => {
      assert.equal(mapRivalUser(fixture, { platform }).recognized, false)
    })
  }

  const invalidContainers = [
    ['missing user', { stats: { followerCount: 0 } }],
    ['missing stats', { user: { nickname: 'Fixture Creator' } }],
    ['null user', { user: null, stats: { followerCount: 0 } }],
    ['array user', { user: [], stats: { followerCount: 0 } }],
    ['string stats', { user: { nickname: 'Fixture Creator' }, stats: 'stats' }],
    ['array stats', { user: { nickname: 'Fixture Creator' }, stats: [] }],
  ]
  for (const [name, userInfo] of invalidContainers) {
    it(`does not recognize ${name} as the fixed wrapper`, () => {
      assert.equal(map({ userInfo }).recognized, false)
      assert.equal(map({ nickname: 'Old profile', userInfo }).profile.nickname, 'Old profile')
    })
  }

  for (const userInfo of [null, [], 'profile', {}]) {
    it(`rejects wrapper type ${JSON.stringify(userInfo)}`, () => {
      assert.equal(map({ userInfo }).recognized, false)
    })
  }

  const validLeaves = [
    [{ nickname: ' Fixture Creator ' }, {}, 'nickname', 'Fixture Creator'],
    [{ signature: ' Fixture biography ' }, {}, 'bio', 'Fixture biography'],
    [{ avatarLarger: 'https://example.com/avatar.jpg' }, {}, 'avatar_url', 'https://example.com/avatar.jpg'],
    [{ avatarLarger: 'HTTPS://example.com/avatar.jpg' }, {}, 'avatar_url', 'HTTPS://example.com/avatar.jpg'],
    [{}, { followerCount: 0 }, 'followers', 0],
    [{}, { videoCount: 0 }, 'posts_count', 0],
  ]
  for (const [user, stats, field, expected] of validLeaves) {
    it(`recognizes ${field} alone without inventing missing counters`, () => {
      const { recognized, profile } = map({ userInfo: { user, stats } })
      assert.equal(recognized, true)
      assert.equal(profile[field], expected)
      if (field !== 'followers') assert.equal(profile.followers, null)
      if (field !== 'posts_count') assert.equal(profile.posts_count, null)
    })
  }

  const invalidLeaves = [
    [{}, {}],
    [{ nickname: ' ', signature: '\t', avatarLarger: 'file:///private/avatar.jpg' }, {}],
    [{ nickname: 123, signature: false, avatarLarger: 'https://' }, {}],
    [{ avatarLarger: 'https:///example.com/avatar.jpg' }, {}],
    [{ avatarLarger: 'https://invalid host/avatar.jpg' }, {}],
    [{}, { followerCount: -1, videoCount: -2 }],
    [{}, { followerCount: NaN, videoCount: Infinity }],
    [{}, { followerCount: '0', videoCount: '2' }],
    [{ followerCount: 0, videoCount: 2 }, {}],
    [{ name: 'Not an observed leaf' }, { video_count: 2 }],
  ]
  for (const [index, [user, stats]] of invalidLeaves.entries()) {
    it(`does not recognize unusable or misplaced leaves ${index + 1}`, () => {
      const { recognized, profile } = map({ userInfo: { user, stats } })
      assert.equal(recognized, false)
      assert.equal(profile.followers, null)
      assert.equal(profile.posts_count, null)
    })
  }

  it('keeps invalid counters unknown even when a separate valid leaf recognizes the profile', () => {
    const { profile } = map({ userInfo: { user: { nickname: 'Fixture Creator' }, stats: { followerCount: -1, videoCount: '2' } } })
    assert.equal(profile.nickname, 'Fixture Creator')
    assert.equal(profile.followers, null)
    assert.equal(profile.posts_count, null)
    const statsOnly = map({ userInfo: { user: {}, stats: { followerCount: -1, videoCount: 2 } } })
    assert.equal(statsOnly.recognized, true)
    assert.equal(statsOnly.profile.followers, null)
    assert.equal(statsOnly.profile.posts_count, 2)
  })

  it('keeps old valid layers first and does not search deeper wrappers', () => {
    assert.equal(map({ ...fixture, user: { nickname: 'Old profile', fans: '7' } }).profile.nickname, 'Old profile')
    assert.equal(map({ ...fixture, nickname: 'Old flat profile' }).profile.nickname, 'Old flat profile')
    assert.equal(map({ data: fixture }).recognized, false)
    assert.equal(map({ result: fixture }).recognized, false)
  })
})

describe('rival-parsers: post mapping', () => {
  it('maps a posts answer and merges per-field probes', () => {
    const { rows, field_probe } = mapRivalPosts(
      { items: [{ id: 'p1', play_count: 10 }, { aweme_id: 'p2', digg_count: 3 }] },
      { platform: 'tiktok' },
    )
    assert.equal(rows.length, 2)
    assert.equal(rows[0].id, 'p1')
    assert.equal(rows[1].id, 'p2')
    assert.equal(field_probe.views, 'play_count')
    assert.equal(field_probe.likes, 'digg_count')
    assert.equal(field_probe.comments, null)
  })

  it('skips rows that carry no identity instead of fabricating one', () => {
    const { rows } = mapRivalPosts({ items: [{ title: 'no id' }, { id: 'ok' }] }, { platform: 'tiktok' })
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, 'ok')
  })

  it('derives type from the stream or the image list', () => {
    assert.equal(
      normalizeRivalPost({ id: 'a', video_url: 'https://cdn/x.mp4' }, { platform: 'tiktok' }).type,
      'video',
    )
    assert.equal(
      normalizeRivalPost({ id: 'a', images: ['https://cdn/x.jpg'] }, { platform: 'instagram' }).type,
      'image',
    )
    assert.equal(normalizeRivalPost({ id: 'a', text: 'hi' }, { platform: 'x' }).type, 'text')
  })

  it('falls back to the first image when no cover field exists', () => {
    const post = normalizeRivalPost({ id: 'a', images: ['https://cdn/x.jpg'] }, { platform: 'instagram' })
    assert.equal(post.cover_url, 'https://cdn/x.jpg')
  })
})

describe('X direct timeline uses only the existing post-row rules', () => {
  // Synthetic rows shared with the cloud validator; no live row values or
  // additional field aliases are implied by the observed array container.
  const timeline = [
    { id: 'fixture-parent', node: { id: 'fixture-child' } },
    { node: { tweet_id: 'fixture-node' } },
    null,
    {},
  ]

  it('recognizes the direct X array and keeps parent identity ahead of node', () => {
    const mapped = mapRivalPosts({ timeline }, { platform: 'x' })
    assert.equal(mapped.recognized, true)
    assert.equal(mapped.source_count, 4)
    assert.deepEqual(mapped.rows.map((row) => row.id), ['fixture-parent', 'fixture-node'])
    assert.equal(mapped.field_probe.id, 'id')
    assert.equal(mapped.rows.every((row) => row.posted_at === null && row.cover_url === '' && row.video_url === ''), true)
  })

  it('retains the existing string and finite numeric identity rule', () => {
    const mapped = mapRivalPosts({ timeline: [{ id: 'fixture-id' }, { rest_id: 0 }] }, { platform: 'x' })
    assert.deepEqual(mapped.rows.map((row) => row.id), ['fixture-id', '0'])
  })

  it('keeps an explicitly empty direct array separate from unusable nonempty rows', () => {
    const empty = mapRivalPosts({ timeline: [] }, { platform: 'x' })
    assert.equal(empty.recognized, true)
    assert.equal(empty.source_count, 0)
    assert.deepEqual(empty.rows, [])
    const unusable = mapRivalPosts({ timeline: [{}, null, false, 'text'] }, { platform: 'x' })
    assert.equal(unusable.recognized, true)
    assert.equal(unusable.source_count, 4)
    assert.deepEqual(unusable.rows, [])
  })

  for (const items of [[], [{}], [{ id: 'old-post' }]]) {
    it(`does not replace the previously recognized items ${JSON.stringify(items)}`, () => {
      const mapped = mapRivalPosts({ items, timeline }, { platform: 'x' })
      assert.equal(mapped.recognized, true)
      assert.equal(mapped.source_count, items.length)
      assert.deepEqual(mapped.rows.map((row) => row.id), items[0]?.id ? ['old-post'] : [])
    })
  }

  for (const platform of ['tiktok', 'instagram', 'youtube', 'unknown']) {
    it(`does not add a timeline container to ${platform}`, () => {
      const mapped = mapRivalPosts({ timeline }, { platform })
      assert.equal(mapped.recognized, false)
      assert.deepEqual(mapped.rows, [])
    })
  }

  const unsupported = [
    ['the unobserved timeline_v2 array', { timeline_v2: timeline }],
    ['an object timeline', { timeline: { items: [{ id: 'not-a-direct-array' }] } }],
    ['a nested data timeline', { data: { timeline } }],
    ['a nested user timeline', { user: { timeline } }],
    ['a bare array', timeline],
    ['a null timeline', { timeline: null }],
    ['a string timeline', { timeline: 'not-an-array' }],
    ['an unknown legacy identity', { timeline: [{ legacy: { id: 'not-a-new-alias' } }] }],
    ['a deeper node identity', { timeline: [{ node: { node: { id: 'not-a-new-path' } } }] }],
  ]
  for (const [name, data] of unsupported) {
    it(`does not consume ${name}`, () => {
      assert.deepEqual(mapRivalPosts(data, { platform: 'x' }).rows, [])
    })
  }

  it('keeps the platform-independent container helper unchanged', () => {
    assert.deepEqual(unwrapRivalPostRows({ timeline }), [])
  })

  it('requires an explicit X context without breaking an omitted context', () => {
    assert.equal(mapRivalPosts({ timeline }).recognized, false)
    assert.equal(mapRivalPosts({}, null).recognized, false)
  })
})

describe('rival-parsers: empty sentinel detection', () => {
  it('flags the hub sentinel, an empty answer and an empty list answer', () => {
    assert.equal(isEmptyPayload({ text: null }), true)
    assert.equal(isEmptyPayload({}), true)
    assert.equal(isEmptyPayload(null), true)
    // An empty list answer carries no content either: `posts` stores zero rows
    // and `user` is reported as `no-content` (see rival-remote.js).
    assert.equal(isEmptyPayload({ items: [] }), true)
    assert.equal(isEmptyPayload({ data: { items: [] } }), true)
  })

  it('does not flag an answer with content', () => {
    assert.equal(isEmptyPayload({ text: 'hello' }), false)
    assert.equal(isEmptyPayload({ items: [{ id: 'a' }] }), false)
    assert.equal(isEmptyPayload({ items: [{}] }), false)
    assert.equal(isEmptyPayload({ play_count: 0 }), false)
  })
})

describe('T01 completion criteria: constants are the single source of truth', () => {
  it('exports the cost contract and cadence constants', () => {
    assert.equal(LIMIT_CALLS_PER_ACCOUNT_CYCLE, 2)
    assert.deepEqual([...BACKOFF_MINUTES], [5, 15, 60])
    assert.deepEqual([...REFRESH_INTERVAL_CHOICES], [24, 12, 48, 0])
    // #3454: the monitor set grows to six; the cloud catalog keeps collecting
    // the original four (asserted as a separate constant below).
    assert.deepEqual(RIVAL_PLATFORMS, ['tiktok', 'instagram', 'youtube', 'x', 'douyin', 'xiaohongshu'])
  })
})

describe('rival-identity: douyin and xiaohongshu (six-platform classification, #3454)', () => {
  it('classifies both UID profile shapes as accounts', () => {
    const cases = [
      ['https://www.douyin.com/user/MS4wLjABAAAA1234567890abcdef', 'douyin', 'MS4wLjABAAAA1234567890abcdef'],
      ['https://www.douyin.com/share/user/MS4wLjABAAAA1234567890abcdef', 'douyin', 'MS4wLjABAAAA1234567890abcdef'],
      ['https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4?xsec_token=abc', 'xiaohongshu', '5f3a1b2c3d4e5f60718293a4'],
    ]
    for (const [url, platform, externalId] of cases) {
      const result = detectInputKind(url)
      assert.equal(result.kind, 'account', url)
      assert.equal(result.platform, platform, url)
      assert.equal(result.identity.external_id, externalId, url)
      assert.equal(result.identity.external_id_kind, 'uid', url)
      assert.equal(result.identity.handle, externalId, url)
      assert.equal(result.identity.profile_url.startsWith('https://'), true, url)
    }
    // `/share/user/<id>` 归一成规范主页：重新导入时 profile_url 不随分享形式变化。
    assert.equal(
      detectInputKind('https://www.douyin.com/share/user/MS4wLjABAAAA1234567890abcdef').identity.profile_url,
      'https://www.douyin.com/user/MS4wLjABAAAA1234567890abcdef',
    )
  })

  it('hands every work page and short link to the content pipeline', () => {
    const contentUrls = [
      'https://www.douyin.com/video/7321234567890123456',
      'https://www.douyin.com/note/7321234567890123456',
      'https://www.douyin.com/share/video/7321234567890123456',
      'https://www.iesdouyin.com/share/video/7321234567890123456',
      'https://v.douyin.com/iJabc12/',
      'https://www.xiaohongshu.com/explore/66abcdef0123456789abcdef',
      'https://www.xiaohongshu.com/discovery/item/66abcdef0123456789abcdef',
      'https://www.xiaohongshu.com/item/66abcdef0123456789abcdef',
      'https://xhslink.com/aBcDeF',
      'https://www.douyin.com/',
    ]
    for (const url of contentUrls) {
      const result = detectInputKind(url)
      assert.equal(result.kind, 'content', url)
      assert.notEqual(result.platform, 'unknown', url)
      assert.equal(parseRivalIdentity(url), null, url)
    }
  })

  it('rebuilds a UID profile url when none was stored', () => {
    assert.equal(
      rivalProfileUrl({ platform: 'douyin', external_id: 'abc123' }),
      'https://www.douyin.com/user/abc123',
    )
    assert.equal(
      rivalProfileUrl({ platform: 'xiaohongshu', external_id: 'abc123' }),
      'https://www.xiaohongshu.com/user/profile/abc123',
    )
  })

  it('keeps the cloud platform list the collected subset of the monitor set', () => {
    assert.deepEqual(Array.from(CLOUD_RIVAL_PLATFORMS), ['tiktok', 'instagram', 'youtube', 'x'])
    assert.equal(RIVAL_PLATFORMS.length, 6)
    assert.deepEqual(Array.from(RIVAL_PLATFORMS).slice(4), ['douyin', 'xiaohongshu'])
  })
})

describe('rival-identity: upstream 9-platform content compatibility & short-link fixes (#1075)', () => {
  it('classifies all newly supported upstream video/short-link/share-text forms as content', () => {
    const cases = [
      ['https://weixin.qq.com/sph/AB6yttD4dj', 'wechat-channels'],
      ['看看视频号作品 https://weixin.qq.com/sph/AB6yttD4dj ！', 'wechat-channels'],
      ['https://vt.tiktok.com/ZS2abc123/', 'tiktok'],
      ['https://vm.tiktok.com/ZM8abc123/', 'tiktok'],
      ['https://www.tiktok.com/t/ZT8abc123/', 'tiktok'],
      ['https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4/66abcdef0123456789abcdef?xsec_token=tok', 'xiaohongshu'],
      ['https://xhslink.cn/o/abc123', 'xiaohongshu'],
      ['https://www.douyin.com/user/MS4wLjABAAAA123?modal_id=7321234567890123456', 'douyin'],
      ['5.38 复制打开抖音 https://v.douyin.com/iJabc123/ 复制此链接！', 'douyin'],
      ['https://www.kuaishou.com/short-video/3xabcde987654', 'kuaishou'],
      ['https://www.chenzhongtech.com/fw/photo/3xabcde987654', 'kuaishou'],
      ['https://www.gifshow.com/photo/3xabcde987654', 'kuaishou'],
      ['https://v.kuaishou.com/aBc123', 'kuaishou'],
      ['https://www.kuaishou.com/f/X-abc123', 'kuaishou'],
      ['https://www.bilibili.com/video/BV1xx411c7mD', 'bilibili'],
      ['https://www.bilibili.com/video/BV1xx411c7mD?p=2', 'bilibili'],
      ['https://www.bilibili.com/video/av170001/', 'bilibili'],
      ['https://b23.tv/ab12CD', 'bilibili'],
      ['https://instagr.am/reel/CxYz123ab/', 'instagram'],
      ['https://x.com/i/web/status/1234567890123456789', 'x'],
    ]

    for (const [input, expectedPlatform] of cases) {
      const res = detectInputKind(input)
      assert.equal(res.kind, 'content', input)
      assert.equal(res.platform, expectedPlatform, input)
      assert.equal(parseRivalIdentity(input), null, input)
    }
  })

  it('rejects unsupported wechat/bare-home/invalid-page inputs as unknown (fail-closed)', () => {
    const rejected = [
      'https://mp.weixin.qq.com/s/abcdef123456',
      'https://weixin.qq.com/',
      'https://weixin.qq.com/other/AB6yttD4dj',
      'https://channels.weixin.qq.com/web/pages/feed',
      'https://www.kuaishou.com/',
      'https://www.bilibili.com/',
      'https://space.bilibili.com/12345',
      'https://www.bilibili.com/video/BV1xx411c7mD?p=0',
      'https://www.bilibili.com/video/BV1xx411c7mD?p=1000',
      'https://instagr.am/somehandle',
      'https://www.facebook.com/watch/?v=123456789',
      'https://www.threads.net/@creator',
    ]

    for (const url of rejected) {
      const res = detectInputKind(url)
      assert.equal(res.kind, 'unknown', url)
      assert.equal(parseRivalIdentity(url), null, url)
    }
  })

  it('property (seed=1075): deterministic classification invariants hold across valid 9-platform inputs and rejected shapes', () => {
    let state = 1075
    const nextInt = (max) => {
      state = (state * 1664525 + 1013904223) >>> 0
      return state % max
    }
    const randCode = (len, alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789_-') => {
      let out = ''
      for (let i = 0; i < len; i += 1) out += alphabet.charAt(nextInt(alphabet.length))
      return out
    }
    const randDigits = (len) => {
      let out = ''
      for (let i = 0; i < len; i += 1) out += String(1 + nextInt(9))
      return out
    }

    for (let i = 0; i < 60; i += 1) {
      const sphCode = randCode(6 + (i % 10), 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-')
      const digits19 = randDigits(19)
      const note24 = randCode(24, '0123456789abcdef')
      const ksCode = randCode(12, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-')
      const bvSuffix = randCode(10, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789')
      const ttShort = randCode(8, 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789')
      const validUrls = [
        `https://weixin.qq.com/sph/${sphCode}`,
        `https://www.douyin.com/user/MS4wLjAB${sphCode}?modal_id=${digits19}`,
        `https://www.xiaohongshu.com/user/profile/5f3a1b2c3d4e5f60718293a4/${note24}`,
        `https://www.kuaishou.com/short-video/${ksCode}`,
        `https://www.bilibili.com/video/BV${bvSuffix}?p=${(i % 9) + 1}`,
        `https://vt.tiktok.com/${ttShort}/`,
        `https://instagr.am/reel/${ksCode}/`,
        `https://x.com/i/web/status/${digits19}`,
      ]
      for (const target of validUrls) {
        assert.equal(detectInputKind(target).kind, 'content', target)
        assert.equal(detectInputKind(`分享 ${target} ，请查看`).kind, 'content', target)
      }
      assert.equal(detectInputKind(`https://mp.weixin.qq.com/s/${sphCode}`).kind, 'unknown')
      assert.equal(detectInputKind(`https://channels.weixin.qq.com/sph/${sphCode}`).kind, 'unknown')
    }
  })
})
