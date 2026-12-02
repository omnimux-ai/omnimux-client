export const PLUGIN_ID = 'omnimux-social'
export const ROUTE_PREFIX = '/omnimux/social'
export const MCP_SERVER_NAME = 'omnimux-social-browser'
export const MCP_TOOL_PREFIX = `mcp__${MCP_SERVER_NAME}__fury_`
export const STORAGE_REL_DIR = 'omnimux/social'
export const SOCKET_PREFIX = 'omx-soc-'

export const PINNED_UPSTREAM = Object.freeze({
  project: 'PiBrowse',
  repo: 'https://github.com/aronhy/pibrowse',
  owner: 'aronhy',
  repoName: 'pibrowse',
  releaseTag: 'v0.5.5',
  sourceCommit: 'c72bc3654e7c70d6d5b654c30ee105e99cd60cba',
  prebuiltTarget: 'darwin-arm64',
  chromiumMajor: '157',
  license: 'AGPL-3.0-or-later',
})

export const SUPPORTED_PLATFORMS = Object.freeze(['tiktok', 'x', 'youtube', 'instagram'])
export const ACCOUNT_STATUSES = Object.freeze(['active', 'paused', 'archived'])
export const LOGIN_STATES = Object.freeze(['logged_in', 'expired', 'needs_login', 'unknown', 'suspended'])
export const CONSISTENCY_LEVELS = Object.freeze(['pass', 'warn', 'high'])

export const SOCIAL_TOOL_NAMES = Object.freeze([
  'social_accounts_list',
  'social_accounts_manage',
  'social_consistency_check',
  'social_runtime_status',
  'social_runtime_manage',
  'social_team_sync',
])

export const UPSTREAM_MCP_TOOL_NAMES = Object.freeze([
  'fury_profiles_list',
  'fury_profiles_launch',
  'fury_profiles_stop',
  'fury_profiles_create',
  'fury_profiles_update',
  'fury_profiles_delete',
  'fury_pages_list',
  'fury_pages_open',
  'fury_pages_close',
  'fury_pages_navigate',
  'fury_pages_snapshot',
  'fury_pages_click',
  'fury_pages_type',
  'fury_pages_press',
  'fury_pages_scroll',
  'fury_pages_screenshot',
  'fury_cookies_list',
  'fury_cookies_set',
  'fury_warm_run',
])
