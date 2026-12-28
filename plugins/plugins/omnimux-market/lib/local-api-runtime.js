/**
 * 官方 `@deepseek-ai/dsh-client-ui-agent-preset` 的 seat 控制器在收到
 * `settings/document-updated`（命名空间 `agent-preset-registry`）时重读列表，
 * 市场安装/禁用/启动恢复后由 host 注入此钩子广播一次，免重启即时可见。
 */
let agentPresetsNotify = null;
export function setAgentPresetsNotify(fn) {
    agentPresetsNotify = typeof fn === 'function' ? fn : null;
}
export function notifyAgentPresetsChanged() {
    try {
        agentPresetsNotify?.();
    }
    catch (err) {
        console.warn(`[omnimux-market] agentPresetsNotify failed: ${err instanceof Error ? err.message : String(err)}`);
    }
}
/**
 * 官方 `ctx.agentPresets.list()` 发现服务注入点。
 * 专家市场以官方动态注册表为唯一运行态权威数据源。
 */
let agentPresetsProvider = null;
export function setAgentPresetsProvider(fn) {
    agentPresetsProvider = typeof fn === 'function' ? fn : null;
}
export function getAgentPresetsProvider() {
    return agentPresetsProvider;
}
/**
 * 动态专家注册运行时注入点（host 侧注入 `ExpertPresetRuntime`）。
 */
let expertPresetRuntime = null;
export function setExpertPresetRuntime(runtime) {
    expertPresetRuntime = runtime ?? null;
}
export function getExpertPresetRuntime() {
    return expertPresetRuntime;
}
/**
 * DSH 原生 `ctx.skills` 运行时只读注入点（host 侧注入），用于：
 * 1. `handleSkillList` 汇报真实运行态 Provider 可用技能（排除远端目录占位 `omnimux-catalog`）；
 * 2. `handleTryAttach` 在本地包未命中时向运行态 `ctx.skills.get(slug)` 解析正文。
 */
let skillsRuntimeProvider = null;
export function setSkillsRuntimeProvider(provider) {
    skillsRuntimeProvider = provider ?? null;
}
export function getSkillsRuntimeProvider() {
    return skillsRuntimeProvider;
}
let activeProfileContextProvider = null;
export function setActiveProfileContextProvider(fn) {
    activeProfileContextProvider = typeof fn === 'function' ? fn : null;
}
export function getActiveProfileContextProvider() {
    return activeProfileContextProvider;
}
export async function listLiveRuntimeProviderSlugs() {
    if (!skillsRuntimeProvider || typeof skillsRuntimeProvider.list !== 'function')
        return [];
    try {
        const entries = await skillsRuntimeProvider.list();
        if (!Array.isArray(entries))
            return [];
        const out = [];
        const seen = new Set();
        for (const entry of entries) {
            const slug = String(entry?.name || '').trim();
            if (!slug || seen.has(slug))
                continue;
            // `omnimux-catalog` 暴露全量目录（含未安装远端 git 项），不代表已安装/已注册的运行态技能
            if (String(entry?.provider || '') === 'omnimux-catalog')
                continue;
            seen.add(slug);
            out.push(slug);
        }
        return out;
    }
    catch (err) {
        console.warn(`[omnimux-market] skillsRuntimeProvider.list failed: ${err instanceof Error ? err.message : String(err)}`);
        return [];
    }
}
