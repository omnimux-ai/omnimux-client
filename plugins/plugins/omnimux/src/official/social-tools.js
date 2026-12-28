/**
 * Register the generic social-data gateway tool and platform-specific read tools
 * (`tiktok`, `instagram`, `x`, `youtube`) onto the official Hub tool registrar.
 *
 * Uses literal `tool('omnimux_...', ...)` calls so static agent-tool contract
 * verification continues to match every declared tool.
 *
 * @param {(name: string, description: string, fields: Record<string, object>, run: (args: Record<string, unknown>, exec?: any) => Promise<unknown>) => void} tool
 * @param {(args: Record<string, unknown>, exec?: any) => Promise<unknown>} fetchSocial
 */
export function registerSocialReadTools(tool, fetchSocial) {
  tool(
    'omnimux_social_data',
    [
      'Fetch read-only OmniMux social post/profile/shop data (NOT publishing).',
      'Required pair platform+capability:',
      'tiktok/video|user|posts|search|shop_product_link|shop_product|shop_product_v1|shop_search|shop_seller_products|shop_reviews,',
      'instagram/post|user|posts|search, youtube/video|user|posts|search, x/tweet|user|posts|search.',
      'Pass url and/or id and/or query (and optional region for TikTok Shop); hub maps them to upstream top-level fields',
      '(x/tweet→tweet_id from status URL or numeric id; tiktok/video→aweme_id; instagram/post→url;',
      'youtube/video→video_id; */search→keyword|query|search_query; profiles→username|screen_name|channel_id|uniqueId;',
      'tiktok/shop_product_link→share_link; tiktok/shop_product→product_id+region via tiktok-shop-product-v3;',
      'tiktok/shop_product_v1→product_id+region via tiktok-shop-product).',
      'Returns {platform,capability,model,field,value,extras,data}.',
      'For x/tweet, data typically includes text/display_text, author{name,screen_name,image},',
      'engagement (likes/views/retweets/replies/bookmarks), and media attachments:',
      'data.media.video[].variants[].url (mp4/m3u8), data.media.video[].media_url_https (thumb),',
      'plus data.entities.media[] (type, media_url_https, expanded_url, video_info.variants).',
      'X/tweet reads public X embeds first; other capabilities and cloud fallback require OMNIMUX_API_KEY. Example: {platform:"x", capability:"tweet", url:"https://x.com/<user>/status/<tweet_id>"}.',
      'Shop example: {platform:"tiktok", capability:"shop_product", url:"https://shop.tiktok.com/sg/pdp/<id>", region:"SG"}.',
    ].join(' '),
    {
      platform: { type: 'string', required: true, enum: ['tiktok', 'instagram', 'youtube', 'x'] },
      capability: {
        type: 'string',
        required: true,
        enum: [
          'video', 'user', 'post', 'posts', 'tweet', 'search',
          'shop_product_link', 'shop_product', 'shop_product_v1',
          'shop_search', 'shop_seller_products', 'shop_reviews',
          'shop_shop_link', 'shop_reviews_v2', 'shop_categories',
          'shop_category_products', 'shop_live_products', 'shop_live_products_v2',
          'shop_creator', 'live_room_id', 'shop_search_v2', 'shop_search_suggest',
          'shop_seller_products_v2', 'creator_milestones', 'creator_search_insights',
          'creator_search_detail', 'creator_search_trend', 'creator_search_videos',
        ],
      },
      url: { type: 'string' },
      id: { type: 'string' },
      query: { type: 'string' },
      region: { type: 'string' },
      author_id: { type: 'string' },
    },
    (args, exec) => fetchSocial(args, exec),
  )

  tool(
    'omnimux_tiktok_video',
    'Fetch TikTok video public metadata and direct media download URL by video URL or aweme ID.',
    {
      url: { type: 'string', description: 'TikTok video URL' },
      aweme_id: { type: 'string', description: 'TikTok aweme/video numeric ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'video',
      url: args.url,
      id: args.aweme_id,
    }, exec),
  )

  tool(
    'omnimux_tiktok_user',
    'Fetch TikTok creator public profile metadata by unique handle or secUid.',
    {
      url: { type: 'string', description: 'TikTok creator profile URL' },
      unique_id: { type: 'string', description: 'TikTok username/unique handle (@...)' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'user',
      url: args.url,
      id: args.unique_id,
    }, exec),
  )

  tool(
    'omnimux_tiktok_posts',
    'Fetch TikTok creator recent post video list by unique handle or secUid with optional pagination cursor.',
    {
      url: { type: 'string', description: 'TikTok creator profile URL' },
      unique_id: { type: 'string', description: 'TikTok username/unique handle' },
      cursor: { type: 'string', description: 'Pagination cursor for next page' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'posts',
      url: args.url,
      id: args.unique_id,
      query: args.cursor,
    }, exec),
  )

  tool(
    'omnimux_tiktok_search',
    'Discover short-form TikTok clips and viral creator posts matching a keyword (for TikTok Shop products use omnimux_tiktok_shop_search).',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_tiktok_shop_search',
    'Search TikTok Shop products by keyword and region.',
    {
      query: { type: 'string', required: true, description: 'Product search keyword' },
      region: { type: 'string', description: 'Country/region code (e.g. US, SG, GB, ID, MY, TH, VN, PH). Defaults to SG' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'shop_search_v2',
      query: args.query,
      region: args.region,
    }, exec),
  )

  tool(
    'omnimux_tiktok_shop_product',
    'Fetch TikTok Shop product details and pricing by product ID or product share link.',
    {
      url: { type: 'string', description: 'TikTok Shop product link or share URL' },
      product_id: { type: 'string', description: 'TikTok Shop product numeric ID' },
      region: { type: 'string', description: 'Country/region code (e.g. US, SG). Auto-detected if URL has region' },
    },
    (args, exec) => fetchSocial({
      platform: 'tiktok',
      capability: 'shop_product',
      url: args.url,
      id: args.product_id,
      region: args.region,
    }, exec),
  )

  tool(
    'omnimux_instagram_post',
    'Fetch Instagram post or reel details by post URL or media ID.',
    {
      url: { type: 'string', description: 'Instagram post/reel URL (https://www.instagram.com/p/... or /reel/...)' },
      media_id: { type: 'string', description: 'Instagram media ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'post',
      url: args.url,
      id: args.media_id,
    }, exec),
  )

  tool(
    'omnimux_instagram_user',
    'Fetch Instagram user public profile metadata by username or profile URL.',
    {
      url: { type: 'string', description: 'Instagram profile URL' },
      username: { type: 'string', description: 'Instagram username' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'user',
      url: args.url,
      id: args.username,
    }, exec),
  )

  tool(
    'omnimux_instagram_posts',
    'Fetch Instagram user recent posts list by username with optional pagination token.',
    {
      url: { type: 'string', description: 'Instagram profile URL' },
      username: { type: 'string', description: 'Instagram username' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'posts',
      url: args.url,
      id: args.username,
    }, exec),
  )

  tool(
    'omnimux_instagram_search',
    'Search Instagram public accounts, hashtags, and places by keyword query.',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'instagram',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_x_tweet',
    'Fetch X (Twitter) tweet details, engagement stats, and media attachments by tweet URL or tweet ID.',
    {
      url: { type: 'string', description: 'X / Twitter tweet URL (https://x.com/.../status/...)' },
      tweet_id: { type: 'string', description: 'Numeric tweet ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'tweet',
      url: args.url,
      id: args.tweet_id,
    }, exec),
  )

  tool(
    'omnimux_x_user',
    'Fetch X (Twitter) user profile and follower statistics by username (@screen_name) or profile URL.',
    {
      url: { type: 'string', description: 'X / Twitter profile URL' },
      screen_name: { type: 'string', description: 'X / Twitter username without @' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'user',
      url: args.url,
      id: args.screen_name,
    }, exec),
  )

  tool(
    'omnimux_x_posts',
    'Fetch X (Twitter) user recent tweets/posts timeline by username or user ID.',
    {
      url: { type: 'string', description: 'X / Twitter profile URL' },
      screen_name: { type: 'string', description: 'X / Twitter username' },
      cursor: { type: 'string', description: 'Pagination cursor for next page' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'posts',
      url: args.url,
      id: args.screen_name,
      query: args.cursor,
    }, exec),
  )

  tool(
    'omnimux_x_search',
    'Search X (Twitter) timeline by keyword query.',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'x',
      capability: 'search',
      query: args.query,
    }, exec),
  )

  tool(
    'omnimux_youtube_video',
    'Fetch YouTube video details (title, description, duration, author/channel, thumbnails, metrics, and media stream variants if available) by URL or video ID.',
    {
      url: { type: 'string', description: 'YouTube video URL (watch, youtu.be, or shorts link)' },
      video_id: { type: 'string', description: 'YouTube video ID' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'video',
      url: args.url,
      id: args.video_id,
    }, exec),
  )

  tool(
    'omnimux_youtube_channel',
    'Fetch YouTube channel profile and statistics by channel ID, custom URL, or handle URL.',
    {
      url: { type: 'string', description: 'YouTube channel URL (e.g. https://www.youtube.com/@handle or /channel/UC...)' },
      channel_id: { type: 'string', description: 'YouTube channel ID (UC...) or handle (@...)' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'user',
      url: args.url,
      id: args.channel_id,
    }, exec),
  )

  tool(
    'omnimux_youtube_posts',
    'Fetch public videos/posts list from a YouTube channel by channel ID or channel URL with optional pagination token.',
    {
      url: { type: 'string', description: 'YouTube channel URL' },
      channel_id: { type: 'string', description: 'YouTube channel ID or handle' },
      continuation_token: { type: 'string', description: 'Pagination token for next page of videos' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'posts',
      url: args.url,
      id: args.channel_id,
      query: args.continuation_token,
    }, exec),
  )

  tool(
    'omnimux_youtube_search',
    'Find long-form YouTube uploads, Shorts, and channels ranked for a topic query (use omnimux_youtube_video for a single video ID/URL).',
    {
      query: { type: 'string', required: true, description: 'Search keyword query' },
    },
    (args, exec) => fetchSocial({
      platform: 'youtube',
      capability: 'search',
      query: args.query,
    }, exec),
  )
}
