# Harness 版本兼容

> [English](harness-compatibility.md) | **中文** | [文档索引](README.zh.md)

## 本插件支持到哪

在 `omnimux-client` 单仓中，本插件按 DSH `0.4.0-rc.1` 构建。[插件清单](../package.json)声明了 DSH、Cordis 与 Schemastery 的兼容范围。消息来源声明使用[新类型入口](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.4.0-rc.1/docs/upgrade-guide/v0.4.0-alpha.3/llm-type-map-declarations/guide.zh.md)。

以下保留原上游 `0.1.x` / `0.2.x` 世代兼容演进说明。「完整」是关键词——一条序列只有在本插件需要的每个包都发布到它上面时才算数。

peer 范围现在**同时容纳两代**。本插件自己的范围是 `>=0.1.0-rc.1 <0.1.1-0 || >=0.1.1-rc.0 <0.1.2-0 || >=0.2.1-rc.3 <0.3.0-0`——原有各 tuple 分支逐字保留，只在末尾追加一条 `>=0.2.1-rc.3 <0.3.0-0`。第二个分支必须按元组单独写：npm 不开 `includePrerelease`，单写 `>=0.1.5-rc.3 <0.3.0-0` 会静默排除 `0.2.1-rc.3`（见下面「预发布陷阱」）。0.2.x 上的运行时改造已在同一份源码里落地：配置席就是插件自己的 `Config`，由 harness 的设置服务投影（0.1.x 导出的那两个 helper 已经没了）；持久读取走会话作用域的服务。这条范围说的是「宿主可以是两代之一」，两代都跑过。

`0.1.2-alpha.2` 被刻意排除，两条依据都是实测出来的，不是推测：

- **发布不完整。** `@deepseek-ai/dsh-client-runtime` 在该 tag 上没有构建，整套装不上，`npm install` 直接 `ERESOLVE`。
- **删掉了本插件当时在用的 API。** `@deepseek-ai/dsh-settings` 不再导出 `installSettingsSection` 和 `settingsNamespace`，子路径和兄弟包里也都没有。（`0.2.1-rc.3` 删的是同一批 helper，但带了替代机制，所以那条序列在支持范围内。）

声明支持那条不完整的序列只会让用户拿到安装失败或运行时崩溃，所以它不进范围。**按证据放宽，不靠乐观。**

## 预发布陷阱

node-semver 只有在范围里**某个比较符与该版本的 `major.minor.patch` 元组完全一致、且自身也带预发布标签**时，才放行预发布版本。看着很宽的范围没有用：

```jsonc
// 看起来很宽，实际一个 0.1.x 预发布都匹配不到
">=0.0.1-rc.1 <0.2.0"

// 每个元组一条显式预发布分支 —— 我们用的是这个
">=0.1.0-rc.1 <0.1.1-0 || >=0.1.1-rc.0 <0.1.2-0"
```

harness 正处在预发布序列上，这里写错就意味着每个用户都撞 `ERESOLVE` 然后自己手工绕。`npm run check` 会断言 peer 范围能接纳 `devDependencies` 里 pin 的那个版本，这是让两者不脱节的最省事办法。

## 漂移 job 开了 issue 之后

（原上游独立的 `.github/workflows/harness-compat.yml` 不在本单仓中；兼容性由 `omnimux-client` 工作区门禁验证。）

按这个顺序处理：

1. **先读 typecheck 输出。** 被改名或删除的导出会自己报出来。
2. **判断那条序列是否完整。** 确认本插件依赖的每个 harness 包都真的发了那个版本。不完整的序列还不到适配的时候。
3. **先适配，再放宽。** 先改代码、对着那个 tag 验过，**然后**才扩 peer 范围——并且要在新元组上带预发布标签的比较符。
4. **以 patch 版本发出去。** peer 范围是包契约的一部分，改它需要一个版本号。

**不要为了让 job 变绿而放宽范围。** 范围是一句「什么能跑」的承诺，而这个 job 存在的意义就是让这句承诺保持属实。
