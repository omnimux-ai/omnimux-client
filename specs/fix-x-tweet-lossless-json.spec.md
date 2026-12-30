# 修复 `omnimux_x_tweet` 调用链非无损 JSON 输出

## 根因与假设

1. DSH 工具管道（`app/deepseek-harness/packages/core/tools/src/pipeline.ts` 中的 `snapshotToolValue`）以 `@deepseek-ai/dsh-util-values` 的 `snapshotJsonValue` 校验返回值；只要出现值为 `undefined` 的自有属性、`NaN`、`Infinity` 或 `-0`，即抛出 `Error: tool "omnimux_x_tweet" returned invalid output: value is not lossless JSON`。
2. `plugins/plugins/omnimux/src/official/public-tweet.js` 的 `fetchPublicTweet` 在纯图、纯文、部分字段缺失的 X Article 以及缺少或非法 `duration_millis` 的视频/动图上，会直接生成 `duration: undefined`、`title: undefined`、`excerpt: undefined`、`text: undefined` 或非有限数值（`NaN`/`Infinity`/`-0`）。
3. `omnimux_x_tweet` 可达的 `withPat` 备选路径（`plugins/plugins/omnimux/src/official/research-video.js`）在 `normalizeResearchVideoPayload` 中会向 `variants` 与 `video_versions` 无条件写入值为 `undefined` 的 `width`、`height`、`bitrate_kbps`、`bitrate`、`file_size_bytes`，且 `asFiniteNumber` 未将 `-0` 归一化为 `0`。
4. 历史版本关系：`v2.0.42`（`70b1849a5`，2026-12-28）的 `mount.js` 未对 `fetchSocialData` 套用 `sanitizeLosslessJson`；PR #1422（`8337970ff`，2026-12-29，随 `v2.0.43`/`v2.0.44` 合入）已在 `mount.js` 工具边界增加 `sanitizeLosslessJson(..., { nullishFallback: {} })`。但上游构造器仍会直接产生非无损字段（且 `duration_millis: 'invalid'` 经 `mount.js` 清洗后会落成失真的 `duration: null` 而非省略字段），同时 `official/` 下缺少针对 `omnimux_x_tweet` 调用链的无损 JSON 回归测试。

## 证伪方式

1. 对 `fetchPublicTweet` 注入脱敏的纯图（无 `text`）、纯文、仅含 `title` 或 `preview_text` 的 X Article、无 `duration_millis` 的 `animated_gif`、以及 `duration_millis` 为 `'bad'`/`NaN`/`Infinity`/`-Infinity`/`true`/`null`/`''`/`-0`/`12000` 的视频响应，验证 `isLosslessJson` 为 `true` 且缺省或非法字段被省略而非写入 `undefined` 或 `null`。
2. 对 `normalizeResearchVideoPayload` 注入缺少或非法数值元数据（`'bad'`、`null`、`Infinity`、`1e308`、`-0`）的 `variants` 与顶层回退视频样本，验证 `isLosslessJson` 为 `true`、非法/缺省键被省略且 `-0` 归一化为 `0`。
3. 经 `mountOfficial` 注册的真实 `omnimux_x_tweet` 工具执行上述公开嵌入样本与含 `undefined`/`NaN`/`Infinity`/`-0` 的云端回退样本，验证工具输出始终满足 `isLosslessJson === true` 且非法 `duration_millis` 不产生 `duration: null`。

## 回归验证

### X 公开嵌入解析返回非无损字段与非法时长

- 输入范围：脱敏合成的纯图无正文推文、纯文本推文、仅含 `title` 或 `preview_text` 的 X Article、缺 `duration_millis` 的动图、以及 `duration_millis` 为 `'bad'`、`NaN`、`Infinity`、`-Infinity`、`true`、`null`、`''`、`-0`、`12000` 的视频推文。
- 性质：`fetchPublicTweet` 返回值始终满足 `isLosslessJson`，缺省或非法 `text`/`title`/`excerpt`/`duration` 键不以 `undefined` 或 `null` 出现，`-0` 归一化为 `0`，合法正时长按秒保留。
- 属性用例：`plugins/plugins/omnimux/src/official/public-tweet.test.js`
- 撤回后失败：在未修复的 `public-tweet.js` 上运行 `node --test plugins/plugins/omnimux/src/official/public-tweet.test.js`，退出码 1，`returns lossless JSON without undefined or non-finite fields across photo, text, article, and video duration variants` 报 `AssertionError: photo-only without text must return lossless JSON`（`false !== true`）。
- 恢复后通过：同一命令退出码 0，新增与既有共 10 项测试全部通过。

### 研究视频备选路径写入 undefined 与非有限数值字段

- 输入范围：脱敏合成的 X 平台 DTO，包含缺省 `width`/`height`/`file_size_bytes` 与非法 `bitrate_kbps: 'bad'` 的 `variants` 项，以及顶层回退 `width: -0`、`height: null`、`bitrate_kbps: 1e308`、`file_size_bytes: Infinity` 样本。
- 性质：`normalizeResearchVideoPayload` 返回值满足 `isLosslessJson`，缺省/非法/溢出的数值字段不出现在 `variants` 与 `video_versions` 中，`-0` 归一化为 `0`。
- 属性用例：`plugins/plugins/omnimux/src/official/research-video.test.js`
- 撤回后失败：在未修复的 `research-video.js` 上运行 `node --test plugins/plugins/omnimux/src/official/research-video.test.js`，退出码 1，`omits undefined and non-finite numeric fields from normalized variants and video_versions` 报 `AssertionError: variant with missing numeric metadata must be lossless JSON`（`false !== true`）。
- 恢复后通过：同一命令退出码 0，4/4 项测试全部通过。

### `omnimux_x_tweet` 工具端到端输出契约与非法时长省略

- 输入范围：通过 `mountOfficial` 注册的 `omnimux_x_tweet` 工具，覆盖纯图、纯文、部分 X Article、`duration_millis: 'invalid'` 视频，以及含 `undefined`/`NaN`/`Infinity`/`-0` 的云端回退载荷。
- 性质：`omnimux_x_tweet.execute` 返回值始终满足 `isLosslessJson`，公开嵌入非法时长省略 `duration` 键（不落成 `null`），云端载荷非有限数值与 `-0` 被安全归一化。
- 属性用例：`plugins/plugins/omnimux/src/official/mount.test.js`
- 撤回后失败：在未修复的 `public-tweet.js` 上运行 `node --test plugins/plugins/omnimux/src/official/mount.test.js`，退出码 1，`omnimux_x_tweet always returns lossless JSON across public embed shapes and non-lossless cloud payloads` 报 `AssertionError: public payload 300004 must omit duration`（`true !== false`，非法 `duration_millis` 被算出 `NaN` 后经边界清洗变成 `duration: null`）。
- 恢复后通过：同一命令退出码 0，全部测试通过。

## 兄弟路径排查

- `plugins/plugins/omnimux/src/official/mount.js`：`fetchSocial` 已自 PR #1422（`8337970ff`）起包裹 `sanitizeLosslessJson(..., { nullishFallback: {} })`，并核对 `v2.0.44` 标签已包含该清洗；本轮未重复改动该边界。
- `plugins/plugins/omnimux/src/official/social-data.js`：`pickSocialPayload` 与 `fetchSocialData` 不构造值为 `undefined` 的自有属性，直接透传解析后的 JSON 或 `{ text: content }` / `{ text: null }`。
- `plugins/plugins/omnimux/src/official/social-tools.js` 与 `social-seams.js`：`omnimux_x_tweet` 工具与 `x.getTweet` Seam 均经同一 `fetchSocial` 入口返回。
- 其余非社媒读取工具（`omnimux_accounts_*`、`omnimux_publish_*`、`omnimux_inspiration_*`、`omnimux_analytics_*`）不在本次 `omnimux_x_tweet` 故障作用域内，未扩面改动。
- 时间线说明：脱敏样本时间戳为 2026-12-23，早于 PR #1422 合入时间（2026-12-29）；若正式版环境仍有命中，需同步确认运行实例已加载包含 `mount.js` 清洗与本修复的 `omnimux` 插件版本。
