import { EXTENDED_SOCIAL_PLATFORMS } from 'dsh-ui-kit/social-platforms'

export const PLUGIN_ID = 'omnimux-social'
export const ROUTE_PREFIX = '/omnimux/social'
export const MCP_SERVER_NAME = 'omnimux-social-browser'
export const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__fury_`
export const STORAGE_REL_DIR = 'omnimux/social'
export const SOCKET_PREFIX = 'omx-soc-'
export const SHARED_BUNDLE_PREFIX = 'fury:ork1:'
export const SEAL_INFO = 'fury-seal-v1'
export const HKDF_DOMAIN_PROFILE = 'fury-profile-v1'
export const HKDF_DOMAIN_OSCRYPT = 'fury-oscrypt-v1'
export const HKDF_DOMAIN_FINGERPRINT = 'fury-oscrypt-id-v1'
export const VERIFY_CODE_PREFIX = 'fury verify code v1\0'

export const PINNED_UPSTREAM = Object.freeze({
  project: 'PiBrowse',
  repo: 'https://github.com/aronhy/pibrowse',
  upstreamBase: 'https://github.com/furyteamtop/fury-antidetect-browser',
  owner: 'aronhy',
  repoName: 'pibrowse',
  releaseTag: 'v0.5.5',
  version: '0.5.5',
  sourceCommit: 'c72bc3654e7c70d6d5b654c30ee105e99cd60cba',
  prebuiltTarget: 'darwin-arm64',
  chromiumMajor: '157',
  chromiumVersion: '157.0.8103.39',
  license: 'AGPL-3.0-or-later',
  supportedPrebuiltTargets: Object.freeze(['darwin-arm64']),
  assets: Object.freeze({
    'darwin-arm64': Object.freeze({
      dmg: Object.freeze({
        filename: 'pibrowse-0.5.5-macos-arm64.dmg',
        url: 'https://github.com/aronhy/pibrowse/releases/download/v0.5.5/pibrowse-0.5.5-macos-arm64.dmg',
        sizeBytes: 12690152,
        sha256: '33cbc6dd190b47dfca5ff2c3f0dc4c62735c21dd78f8d4005b85efe24f8c1183',
        appRelativeAgentPath: 'PiBrowse.app/Contents/MacOS/fury-agent',
      }),
      core: Object.freeze({
        filename: 'pibrowse-core-0.5.5-macos-arm64.tar.xz',
        url: 'https://github.com/aronhy/pibrowse/releases/download/v0.5.5/pibrowse-core-0.5.5-macos-arm64.tar.xz',
        sizeBytes: 119633052,
        sha256: 'a2fedc58e4b8b63ffec8a517aadf59ba7abc13526baf7a49c53b0f29d817a80a',
      }),
    }),
  }),
})

export const SUPPORTED_PLATFORMS = EXTENDED_SOCIAL_PLATFORMS
export const ACCOUNT_STATUSES = Object.freeze(['active', 'paused', 'archived'])
export const LOGIN_STATES = Object.freeze(['logged_in', 'expired', 'needs_login', 'unknown', 'suspended'])
export const CONSISTENCY_LEVELS = Object.freeze(['pass', 'warn', 'high'])
export const PUBLISH_VISIBILITIES = Object.freeze(['public', 'friends', 'private', 'unlisted'])

export const RUNTIME_KINDS = Object.freeze(['browser', 'device', 'official_api'])
export const OFFICIAL_ACCOUNT_PREFIX = 'official:tiktok_direct:'
export const DEVICE_PROVIDERS = Object.freeze(['local', 'cloud'])
export const DEVICE_OS_LIST = Object.freeze(['ios'])
export const DEVICE_TRANSPORTS = Object.freeze(['usb', 'wifi'])
export const DEVICE_DRIVER_BACKENDS = Object.freeze(['auto', 'iphone_control', 'wda_direct'])
export const DEVICE_STATUSES = Object.freeze([
  'ready',
  'connected_no_wda',
  'locked',
  'busy',
  'offline',
  'needs_trust',
  'needs_developer_mode',
  'needs_signing',
  'error',
])

export const IOS_PLATFORM_BUNDLE_IDS = Object.freeze({
  tiktok: 'com.zhiliaoapp.musically',
  x: 'com.atebits.Tweetie2',
  youtube: 'com.google.ios.youtube',
  instagram: 'com.burbn.instagram',
  facebook: 'com.facebook.Facebook',
  douyin: 'com.ss.iphone.ugc.Aweme',
  xhs: 'com.xingin.discover',
  kuaishou: 'com.jiangjia.gif',
  'wechat-channels': 'com.tencent.xin',
  bilibili: 'tv.danmaku.bilianime',
})

export const SOCIAL_TOOL_NAMES = Object.freeze([
  'social_accounts_list',
  'social_accounts_manage',
  'social_consistency_check',
  'social_runtime_status',
  'social_runtime_manage',
  'social_devices_manage',
  'social_team_sync',
  'social_publish_manage',
  'social_risk_manage',
  'social_analytics',
  'social_data_collect',
  'social_auto_scripts',
  'social_auto_plans',
  'social_auto_runs',
  'social_auto_dicts',
])

export const RISK_STAGES = Object.freeze(['new', 'warming', 'active', 'cooling', 'restricted'])

export const RISK_STAGE_QUOTAS = Object.freeze({
  new: Object.freeze({ maxWritesPerHour: 1, maxWritesPerDay: 2, minIntervalMs: 300_000 }),
  warming: Object.freeze({ maxWritesPerHour: 3, maxWritesPerDay: 6, minIntervalMs: 60_000 }),
  active: Object.freeze({ maxWritesPerHour: 8, maxWritesPerDay: 24, minIntervalMs: 0 }),
  cooling: Object.freeze({ maxWritesPerHour: 1, maxWritesPerDay: 2, minIntervalMs: 1_800_000 }),
  restricted: Object.freeze({ maxWritesPerHour: 0, maxWritesPerDay: 0, minIntervalMs: Number.POSITIVE_INFINITY }),
})

export const RISK_PRESET_IDS = Object.freeze(['conservative', 'balanced', 'high_volume'])

export const RISK_PRESETS = Object.freeze({
  conservative: Object.freeze({
    new: Object.freeze({ maxWritesPerHour: 1, maxWritesPerDay: 1, minIntervalMs: 600_000 }),
    warming: Object.freeze({ maxWritesPerHour: 2, maxWritesPerDay: 4, minIntervalMs: 180_000 }),
    active: Object.freeze({ maxWritesPerHour: 4, maxWritesPerDay: 12, minIntervalMs: 60_000 }),
    cooling: RISK_STAGE_QUOTAS.cooling,
    restricted: RISK_STAGE_QUOTAS.restricted,
  }),
  balanced: RISK_STAGE_QUOTAS,
  high_volume: Object.freeze({
    new: Object.freeze({ maxWritesPerHour: 2, maxWritesPerDay: 4, minIntervalMs: 180_000 }),
    warming: Object.freeze({ maxWritesPerHour: 5, maxWritesPerDay: 12, minIntervalMs: 30_000 }),
    active: Object.freeze({ maxWritesPerHour: 15, maxWritesPerDay: 50, minIntervalMs: 0 }),
    cooling: RISK_STAGE_QUOTAS.cooling,
    restricted: RISK_STAGE_QUOTAS.restricted,
  }),
})

export const EXIT_IP_CIRCUIT_BREAKER_MS = 900_000

export const STEPPED_BACKOFF_MS = Object.freeze([60_000, 300_000, 900_000, 3_600_000])

export const RECOVERY_PROBE_TARGET = 3

export const PUBLISH_ACTIONS = Object.freeze(['publish', 'platform_draft'])
export const PLATFORM_DRAFT_SUPPORTED = Object.freeze([
  'douyin',
  'xhs',
  'tiktok',
  'wechat-channels',
  'bilibili',
  'kuaishou',
])
export const PUBLISH_STATUSES = Object.freeze([
  'draft',
  'scheduled',
  'paused_schedule',
  'missed',
  'queued',
  'preflight',
  'inject',
  'awaiting_confirm',
  'submitting',
  'published',
  'saved_to_platform_draft',
  'needs_human_auth',
  'failed',
  'uncertain',
  'cancelled',
])

export const PLATFORM_ALLOWED_HOSTS = Object.freeze({
  tiktok: Object.freeze(['tiktok.com']),
  x: Object.freeze(['x.com', 'twitter.com']),
  youtube: Object.freeze(['youtube.com', 'studio.youtube.com', 'accounts.google.com']),
  instagram: Object.freeze(['instagram.com']),
  facebook: Object.freeze(['facebook.com']),
  douyin: Object.freeze(['douyin.com', 'creator.douyin.com']),
  xhs: Object.freeze(['xiaohongshu.com']),
  kuaishou: Object.freeze(['kuaishou.com', 'cp.kuaishou.com']),
  'wechat-channels': Object.freeze(['channels.weixin.qq.com']),
  bilibili: Object.freeze(['bilibili.com', 'member.bilibili.com']),
})

export const PLATFORM_LOGIN_URLS = Object.freeze({
  tiktok: 'https://www.tiktok.com/login',
  x: 'https://x.com/i/flow/login',
  youtube: 'https://accounts.google.com/ServiceLogin?service=youtube&continue=https%3A%2F%2Fwww.youtube.com%2F',
  instagram: 'https://www.instagram.com/accounts/login/',
  facebook: 'https://www.facebook.com/login/',
  douyin: 'https://creator.douyin.com/',
  xhs: 'https://creator.xiaohongshu.com/login',
  kuaishou: 'https://passport.kuaishou.com/pc/account/login/?sid=kuaishou.web.cp.api&callback=https%3A%2F%2Fcp.kuaishou.com%2Frest%2Finfra%2Fsts%3FfollowUrl%3Dhttps%253A%252F%252Fcp.kuaishou.com%252Fprofile%26setRootDomain%3Dtrue',
  'wechat-channels': 'https://channels.weixin.qq.com/login.html',
  bilibili: 'https://passport.bilibili.com/login',
})

export const PLATFORM_STUDIO_URLS = Object.freeze({
  tiktok: 'https://www.tiktok.com/tiktokstudio/upload?from=webapp',
  x: 'https://x.com/compose/post',
  youtube: 'https://studio.youtube.com/',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://www.facebook.com/',
  douyin: 'https://creator.douyin.com/creator-micro/content/upload',
  xhs: 'https://creator.xiaohongshu.com/publish/publish?source=official',
  kuaishou: 'https://cp.kuaishou.com/article/publish/video',
  'wechat-channels': 'https://channels.weixin.qq.com/platform/post/create',
  bilibili: 'https://member.bilibili.com/platform/upload/video/frame?page_from=creative_home_top_upload',
})

export const PLATFORM_MANAGE_URLS = Object.freeze({
  tiktok: 'https://www.tiktok.com/tiktokstudio/content',
  x: 'https://x.com/home',
  youtube: 'https://studio.youtube.com/',
  instagram: 'https://www.instagram.com/',
  facebook: 'https://www.facebook.com/',
  douyin: 'https://creator.douyin.com/creator-micro/content/manage',
  xhs: 'https://creator.xiaohongshu.com/new/note-manager',
  kuaishou: 'https://cp.kuaishou.com/article/manage/video',
  'wechat-channels': 'https://channels.weixin.qq.com/platform/post/list',
  bilibili: 'https://member.bilibili.com/platform/upload-manager/article',
})

export const UPSTREAM_MCP_TOOL_NAMES = Object.freeze([
  'fury_status',
  'fury_list_profiles',
  'fury_list_proxies',
  'fury_list_personas',
  'fury_create_profiles',
  'fury_update_profile',
  'fury_add_proxies',
  'fury_move_to_trash',
  'fury_start_profile',
  'fury_stop_profile',
  'fury_open_url',
  'fury_read_page',
  'fury_click',
  'fury_type',
  'fury_screenshot',
  'fury_warm_up',
  'fury_warm_status',
  'fury_farm_plan',
  'fury_farm_status',
])

export const ARGON2_PARAMS = Object.freeze({
  memoryKiB: 262144,
  iterations: 3,
  parallelism: 1,
  dkLen: 32,
})

export const AUTOMATION_TARGET_TYPES = Object.freeze(['mobile', 'browser'])

export const AUTOMATION_PLATFORMS = Object.freeze(['tiktok'])

export const AUTOMATION_PLAN_FREQUENCIES = Object.freeze(['once', 'daily', 'weekly', 'custom_dates'])

export const AUTOMATION_PLAN_STATUSES = Object.freeze(['enabled', 'paused', 'completed'])

export const AUTOMATION_RUN_STATUSES = Object.freeze([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'needs_human_auth',
])

export const AUTOMATION_TASK_STATUSES = Object.freeze([
  'queued',
  'running',
  'succeeded',
  'failed',
  'cancelled',
  'needs_human_auth',
  'skipped',
])

export const AUTOMATION_ERROR_CODES = Object.freeze({
  CANCELLED: '20002',
  NON_ENGLISH_TEXT: '20008',
  CAPTCHA_REQUIRED: '20115',
  HUMAN_AUTH_REQUIRED: '20133',
  RETRY_LIMIT_EXCEEDED: '48000',
})

export const AUTOMATION_LIMITS = Object.freeze({
  MAX_MANUAL_RETRIES: 5,
  MAX_AUTO_RETRIES: 3,
  DEFAULT_CIRCUIT_BREAKER_THRESHOLD: 3,
  MAX_TIMER_SLICE_MS: 3_600_000,
  MAX_RUNS_RETAINED: 500,
  MAX_DICT_ITEMS: 500,
  MAX_ACCOUNT_BATCH: 100,
})

export const TIKTOK_WARMUP_ACTIONS = Object.freeze([
  'browse_feed',
  'search_video',
  'search_profile',
])

export const TIKTOK_WARMUP_INTERACTION_MODES = Object.freeze([
  'like_video',
  'collect_video',
  'follow_author',
  'browse_comments',
])
