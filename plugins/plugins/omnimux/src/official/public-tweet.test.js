import assert from 'node:assert/strict'
import { it } from 'node:test'
import { isLosslessJson } from '../../lib/host-kit.js'
import { fetchPublicTweet } from './public-tweet.js'
import { fetchSocialData } from './social-data.js'
const post = { id_str: '12345', text: 'mixed post', mediaDetails: [
  { type: 'video', media_url_https: 'https://pbs.twimg.com/thumb.jpg', video_info: { duration_millis: 12000, variants: [{content_type:'video/mp4',bitrate:1,url:'https://video.twimg.com/a.mp4'}] } },
  { type: 'photo', media_url_https: 'https://pbs.twimg.com/photo.jpg' },
] }
it('reads only the requested public post and preserves video plus independent photo', async () => {
 let seen
 const data = await fetchPublicTweet('12345', { fetcher: async (url,init) => {seen={url,init};return {ok:true,json:async()=>post}} })
 assert.equal(data.images[0], 'https://pbs.twimg.com/photo.jpg')
 assert.equal(data.media.video.length,1)
 assert.equal(data.duration,12)
 assert.equal(seen.init.redirect,'error')
 assert.equal(seen.init.headers.authorization,undefined)
 assert.match(seen.url,/^https:\/\/cdn.syndication.twimg.com\/tweet-result\?id=12345/)
})
it('public success needs no cloud credentials or request', async () => {
 const result = await fetchSocialData({ withSk:async()=>assert.fail('cloud must not run') },{platform:'x',capability:'tweet',id:'12345'},{fetcher:async()=>({ok:true,json:async()=>post})})
 assert.equal(result.source,'x-public-embed')
 assert.equal(result.data.images.length,1)
})
it('falls back to configured cloud once when public source is unavailable', async () => {
 let calls=0
 const result = await fetchSocialData({withSk:async()=>{calls++;return {data:post}}},{platform:'x',capability:'tweet',id:'12345'},{fetcher:async()=>({ok:false,status:404})})
 assert.equal(calls,1);assert.equal(result.data,post)
})
it('rejects mismatched identities and follows no quoted post', async () => {
 await assert.rejects(fetchPublicTweet('12345',{fetcher:async()=>({ok:true,json:async()=>({...post,id_str:'999'})})}),{code:'omnimux-request-failed'})
})
it('actual caller cancellation issues no fallback', async () => {
 const controller=new AbortController()
 await assert.rejects(fetchSocialData({withSk:async()=>assert.fail('cancelled cloud')},{platform:'x',capability:'tweet',id:'12345'},{signal:controller.signal,fetcher:async()=>{controller.abort();throw new Error('closed')}}),{name:'AbortError'})
})
it('public opt-out issues no public request', async () => {
 let calls=0
 await fetchSocialData({withSk:async()=>{calls++;return {data:post}}},{platform:'x',capability:'tweet',id:'12345'},{allowPublicTweet:false,fetcher:async()=>assert.fail('public disabled')})
 assert.equal(calls,1)
})
it('incomplete public media retries the configured cloud instead of declaring success', async () => {
 let calls=0
 await fetchSocialData({withSk:async()=>{calls++;return {data:post}}},{platform:'x',capability:'tweet',id:'12345'},{fetcher:async()=>({ok:true,json:async()=>({...post,mediaDetails:[{type:'video',video_info:{variants:[]}}]})})})
 assert.equal(calls,1)
})

it('extracts X Article title, preview excerpt, cover_url and avatar even when tweet text is empty', async () => {
 const articleTweet = {
  id_str: '987654321',
  text: '',
  user: { name: 'DAN KOE', screen_name: 'thedankoe', profile_image_url_https: 'https://pbs.twimg.com/profile_images/dk.jpg' },
  article: {
   article_results: {
    result: {
     title: 'The deep work routine that changed my life',
     preview_text: 'If you can spend 8 hours building someone else’s dream...',
     cover_media: { media_info: { original_img_url: 'https://pbs.twimg.com/media/article-cover.jpg' } },
    },
   },
  },
 }
 const data = await fetchPublicTweet('987654321', { fetcher: async () => ({ ok: true, json: async () => articleTweet }) })
 assert.equal(data.content_shape, 'article')
 assert.equal(data.title, 'The deep work routine that changed my life')
 assert.equal(data.excerpt, 'If you can spend 8 hours building someone else’s dream...')
 assert.equal(data.cover_url, 'https://pbs.twimg.com/media/article-cover.jpg')
 assert.equal(data.user.profile_image_url_https, 'https://pbs.twimg.com/profile_images/dk.jpg')
})

it('prefers full note_tweet text over truncated tweet text', async () => {
 const longBody = 'First paragraph of a long X post. '.repeat(12).trim()
 const noteTweet = {
  id_str: '246810',
  text: 'First paragraph of a long X post...',
  note_tweet: { note_tweet_results: { result: { text: longBody } } },
 }
 const data = await fetchPublicTweet('246810', { fetcher: async () => ({ ok: true, json: async () => noteTweet }) })
 assert.equal(data.text, longBody)
 assert.equal(data.full_text, longBody)
})

it('returns lossless JSON without undefined or non-finite fields across photo, text, article, and video duration variants', async () => {
  const cases = [
    {
      name: 'photo-only without text',
      payload: {
        id_str: '100001',
        mediaDetails: [{ type: 'photo', media_url_https: 'https://pbs.twimg.com/photo.jpg' }],
      },
      absentKeys: ['text', 'duration'],
      expectedDuration: undefined,
    },
    {
      name: 'text-only',
      payload: { id_str: '100002', text: 'hello' },
      absentKeys: ['duration'],
      expectedDuration: undefined,
    },
    {
      name: 'article with title only',
      payload: { id_str: '100003', text: '', article: { title: 'Only Title' } },
      absentKeys: ['excerpt', 'duration'],
      expectedDuration: undefined,
    },
    {
      name: 'article with excerpt only',
      payload: { id_str: '100004', text: '', article: { preview_text: 'Only Excerpt' } },
      absentKeys: ['title', 'duration'],
      expectedDuration: undefined,
    },
    {
      name: 'animated_gif without duration_millis',
      payload: {
        id_str: '100005',
        text: 'gif post',
        mediaDetails: [{
          type: 'animated_gif',
          media_url_https: 'https://pbs.twimg.com/thumb.jpg',
          video_info: { variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/g.mp4' }] },
        }],
      },
      absentKeys: ['duration'],
      expectedDuration: undefined,
    },
    ...['bad', Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, null, ''].map((raw, idx) => ({
      name: `video with invalid duration_millis (${String(raw)})`,
      payload: {
        id_str: String(100010 + idx),
        text: 'vid post',
        mediaDetails: [{
          type: 'video',
          media_url_https: 'https://pbs.twimg.com/thumb.jpg',
          video_info: {
            duration_millis: raw,
            variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/v.mp4' }],
          },
        }],
      },
      absentKeys: ['duration'],
      expectedDuration: undefined,
    })),
    {
      name: 'video with negative zero duration_millis',
      payload: {
        id_str: '100020',
        text: 'vid zero',
        mediaDetails: [{
          type: 'video',
          media_url_https: 'https://pbs.twimg.com/thumb.jpg',
          video_info: {
            duration_millis: -0,
            variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/v.mp4' }],
          },
        }],
      },
      absentKeys: [],
      expectedDuration: 0,
    },
    {
      name: 'video with positive duration_millis',
      payload: {
        id_str: '100021',
        text: 'vid ok',
        mediaDetails: [{
          type: 'video',
          media_url_https: 'https://pbs.twimg.com/thumb.jpg',
          video_info: {
            duration_millis: 12000,
            variants: [{ content_type: 'video/mp4', url: 'https://video.twimg.com/v.mp4' }],
          },
        }],
      },
      absentKeys: [],
      expectedDuration: 12,
    },
  ]

  for (const item of cases) {
    const result = await fetchPublicTweet(item.payload.id_str, {
      fetcher: async () => ({ ok: true, json: async () => item.payload }),
    })
    assert.equal(isLosslessJson(result), true, `${item.name} must return lossless JSON`)
    for (const key of item.absentKeys) {
      assert.equal(Object.hasOwn(result, key), false, `${item.name} must omit ${key}`)
    }
    if (item.expectedDuration === undefined) {
      assert.equal(result.duration, undefined, item.name)
    } else {
      assert.equal(Object.is(result.duration, item.expectedDuration), true, `${item.name} duration`)
    }
  }
})
