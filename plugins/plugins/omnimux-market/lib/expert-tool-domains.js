/**
 * @file plugins/omnimux-market/src/expert-tool-domains.ts
 * Single Source of Truth for OmniMux managed Host-plane tool domains.
 *
 * Scoped Market Experts declare only the OmniMux domains they need (`toolDomains`).
 * Any currently registered global Host tool belonging to a managed OmniMux domain
 * outside that allowlist is denied via DSH native `ctx.tools.restrict({ deny })`.
 *
 * Critical invariants:
 * - Tools registered in the Agent's own scope (`read`, `write`, `bash`, `skill`,
 *   `subagent`, `ask_user_question`, `web_fetch`, etc.) are automatically exempt
 *   by `@deepseek-ai/dsh-tools`.
 * - Shared Hub core utilities (`omnimux_models_list`, `omnimux_text_complete`,
 *   `omnimux_page_fetch`, `omnimux_jev_decision`, `omnimux_speech_to_text`) are
 *   intentionally unmanaged so every expert retains catalog discovery,
 *   multimodal inspection, web reading, and transcription.
 * - External / user-installed third-party MCP tools (`mcp__*` other than
 *   `mcp__pibrowse__*` and `mcp__omnimux-social-browser__*`) and third-party
 *   Cordis plugins are passed through untouched; generic non-`omnimux_*` domains
 *   use explicit exact tool lists to avoid false positives.
 */
export const ALL_EXPERT_TOOL_DOMAINS = Object.freeze([
    'products',
    'assets',
    'inspiration',
    'workflow',
    'clip',
    'media_gen',
    'tiktok_selection',
    'social_data',
    'social_ops',
    'publish_accounts',
    'analytics',
    'browser',
    'pibrowse',
    'bots',
    'influencer',
    'viewer',
    'market',
    'workbench',
]);
export const MANAGED_DOMAIN_RULES = Object.freeze({
    products: Object.freeze({
        exact: Object.freeze([
            'products_list',
            'products_search',
            'products_get',
            'products_read_media',
            'products_import_from_link',
            'products_create',
            'products_update',
            'products_delete',
            'products_topics',
        ]),
    }),
    assets: Object.freeze({
        exact: Object.freeze([
            'assets_list',
            'assets_search',
            'assets_cloud_save',
            'assets_get',
            'assets_create',
            'assets_update',
            'assets_delete',
            'assets_upload',
            'assets_manage_categories',
            'assets_quick_prompts',
        ]),
    }),
    inspiration: Object.freeze({
        prefixes: Object.freeze(['inspiration_', 'omnimux_inspiration_']),
        exact: Object.freeze([
            'omnimux_creative_templates_search',
            'omnimux_creative_template_get',
            'omnimux_marketing_presets_search',
        ]),
    }),
    workflow: Object.freeze({
        exact: Object.freeze([
            'workflow_connect',
            'workflow_disconnect',
            'workflow_execution_control',
            'workflow_list',
            'workflow_page',
            'workflow_run',
            'workflow_snapshot',
            'workflow_create',
            'workflow_node_add',
            'workflow_node_update',
            'workflow_node_remove',
            'workflow_graph_mutate',
            'workflow_director',
            'workflow_templates',
            'canvas_write_table_node',
            'canvas_get_table_node',
        ]),
    }),
    clip: Object.freeze({
        exact: Object.freeze([
            'clip_list',
            'clip_create',
            'clip_open',
            'clip_get',
            'clip_edit',
            'clip_view',
            'clip_snapshot',
            'clip_diagnostics',
            'clip_export',
            'clip_templates',
            'clip_recipes',
            'clip_recipe_save',
            'clip_recipe_export',
            'clip_recipe_batch',
            'clip_motion_clip',
            'clip_look_media',
            'clip_note_media',
            'clip_analyze',
        ]),
    }),
    media_gen: Object.freeze({
        prefixes: Object.freeze(['omnimux_image_', 'omnimux_video_', 'omnimux_audio_']),
        exact: Object.freeze([
            'video_process',
            'video_depth',
            'video_matting',
            'video_analyze',
            'video_reverse_prompt',
        ]),
    }),
    tiktok_selection: Object.freeze({
        prefixes: Object.freeze(['tiktok_selection_']),
    }),
    social_data: Object.freeze({
        prefixes: Object.freeze(['omnimux_tiktok_', 'omnimux_instagram_', 'omnimux_x_', 'omnimux_youtube_']),
        exact: Object.freeze(['omnimux_social_data']),
    }),
    social_ops: Object.freeze({
        prefixes: Object.freeze(['social_']),
    }),
    publish_accounts: Object.freeze({
        prefixes: Object.freeze(['omnimux_publish_', 'omnimux_accounts_']),
        exact: Object.freeze([
            'accounts_list',
            'accounts_update_group',
            'publish_list_records',
            'publish_create_draft',
            'publish_update_draft',
            'publish_delete_draft',
            'publish_list_accounts',
            'publish_assign_accounts',
            'publish_submit',
            'publish_get_record',
            'publish_retry_task',
        ]),
    }),
    analytics: Object.freeze({
        prefixes: Object.freeze(['omnimux_analytics_']),
        exact: Object.freeze([
            'analytics_query_metrics',
            'analytics_get_summary',
            'analytics_get_local_funnel',
        ]),
    }),
    browser: Object.freeze({
        exact: Object.freeze([
            'browser_snapshot',
            'browser_click',
            'browser_type',
            'browser_press',
            'browser_scroll',
            'browser_navigate',
            'browser_open_tab',
            'browser_list_tabs',
            'browser_get_text',
            'browser_wait',
            'browser_follow_tab',
            'browser_close_tab',
            'browser_back',
            'browser_forward',
            'browser_reload',
            'browser_screenshot',
            'browser_clipboard',
            'browser_upload',
            'browser_devtools_elements',
            'browser_devtools_set_element_style',
            'browser_devtools_set_element_attribute',
            'browser_console_eval',
            'browser_console_logs',
            'browser_devtools_network',
            'browser_devtools_list_requests',
            'browser_devtools_get_request',
            'browser_devtools_request_body',
        ]),
    }),
    // Isolated from `social_ops` so scoped social experts retain controlled `social_*` tools while raw browser automation stays denied.
    pibrowse: Object.freeze({
        prefixes: Object.freeze(['pibrowse_', 'mcp__pibrowse__', 'mcp__omnimux-social-browser__']),
    }),
    bots: Object.freeze({
        prefixes: Object.freeze(['omnimux_bot_']),
    }),
    influencer: Object.freeze({
        exact: Object.freeze([
            'influencer_get_overview',
            'influencer_generate_character',
            'influencer_generate_multiview',
            'influencer_generate_styling',
            'influencer_plan_recreate',
            'influencer_inspect_video',
            'influencer_generate_motion',
            'influencer_upscale',
            'influencer_list_tasks',
            'influencer_save_asset',
        ]),
    }),
    viewer: Object.freeze({
        exact: Object.freeze(['display_file']),
    }),
    market: Object.freeze({
        prefixes: Object.freeze(['skillhub_', 'plaza_']),
        exact: Object.freeze([
            'plugin_search',
            'plugin_install',
            'plugin_uninstall',
            'plugin_list',
            'connector_search',
            'connector_install',
            'connector_uninstall',
            'connector_list',
        ]),
    }),
    workbench: Object.freeze({
        exact: Object.freeze([
            'workbench_get_active_view',
            'workbench_open_tab',
            'omnimux_ask_creative_brief',
        ]),
    }),
});
/**
 * Resolve which OmniMux managed Host domain owns `toolName`, or `null` when
 * `toolName` is a shared Hub core utility or belongs to an external/third-party
 * plugin or MCP server.
 */
export function resolveManagedToolDomain(toolName) {
    if (typeof toolName !== 'string' || !toolName)
        return null;
    for (const domain of ALL_EXPERT_TOOL_DOMAINS) {
        const rule = MANAGED_DOMAIN_RULES[domain];
        if (rule.exact && rule.exact.includes(toolName))
            return domain;
        if (rule.prefixes && rule.prefixes.some((prefix) => toolName.startsWith(prefix)))
            return domain;
    }
    return null;
}
/**
 * Compute the sorted list of global Host tools to hide for an expert whose
 * allowed OmniMux domains are `allowedDomains`.
 *
 * Only tools present in `globalToolNames` are ever returned so calling
 * `ctx.tools.restrict({ deny })` never fails on unloaded optional plugins.
 */
export function computeDeniedTools(globalToolNames, allowedDomains) {
    const allowed = new Set(allowedDomains);
    const seen = new Set();
    const denied = [];
    for (const raw of globalToolNames) {
        const name = typeof raw === 'string' ? raw.trim() : '';
        if (!name || seen.has(name))
            continue;
        seen.add(name);
        const domain = resolveManagedToolDomain(name);
        if (domain !== null && !allowed.has(domain)) {
            denied.push(name);
        }
    }
    return denied.sort();
}
