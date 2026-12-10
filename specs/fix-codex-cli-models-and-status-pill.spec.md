# 修复 Codex / ACP CLI 模型探测及移除状态计数徽章

## 假设

1. Codex CLI 在本机已登录状态下仍显示「未取得模型，请重新扫描」，原因在于 `codex debug models` 硬编码了 5 秒在线刷新超时，当请求 `https://chatgpt.com/backend-api/codex/models` 超过 5 秒时，CLI 以退出码 0 静默回退到随包模型清单，`probeCodexCliModels` 因输出与 `codex debug models --bundled` 完全一致而丢弃全部模型；在存在本地 ChatGPT OAuth 凭据（`auth.json`）时携带 `client_version` 参数在合理超时内直查同一账号目录接口可取得真实可用模型列表。
2. 同类兄弟路径中，ACP CLI（`antigravity`、`grok`）会话虽已在 `session/new` 返回可用模型，但拉起的辅助子进程继承了标准输出文件描述符，导致 `stopChild` 只等待 `close` 事件时超时抛出异常并在 `finally` 中清空已探测模型；改用独立进程组并监听 `exit` 与整组清理可解决同类漏探。
3. 设置页 `AgentPanel` 头部右上角的「已安装 X / 已知 Y」计数徽章（图 2）与卡片列表冗余，应从常规设置与引导页统一移除，同时保留测试连接时的忙碌态指示。

## 证伪方式

- 在隔离工作树下运行 `node --test plugins/plugins/omnimux/src/agents/model-source.test.js`：若 `codex debug models` 超时或返回随包清单时未通过本地 OAuth 凭据回退查询并解析出真实模型，或者缺失 `auth.json` 时仍触发网络请求，则假设 1 被证伪。
- 运行 `node --test plugins/plugins/omnimux/src/agents/acp-cli-cleanup.test.js`：若包含继承 `stdout` 的孙进程的 ACP 夹具仍因 `did not stop after its ACP session ended` 丢弃模型或残留子进程，则假设 2 被证伪。
- 在真实无头 Chromium 中运行 `node --test plugins/plugins/omnimux/src/client/agent-codex-models-and-status.e2e.test.js`：若设置面板仍出现 `已安装` / `已知` 元素，或重新扫描取得模型后仍停留在「未取得模型，请重新扫描」且下拉菜单不可选，则假设 3 被证伪。

## 验收

1. 当 `codex debug models` 失败或返回与 `--bundled` 一致的目录时，若本地存在有效 Codex ChatGPT OAuth 凭据，`probeCodexCliModels` 使用解析出的 CLI 版本作为 `client_version` 查询官方目录接口，按 `visibility === 'list'` 过滤并去重返回真实模型；API-Key 模式、缺少凭据、非 2xx、重定向、超限响应均 fail-closed 返回空数组且无凭据泄露。
2. ACP 探测在 CLI 派生继承标准输出的辅助进程时仍返回 `signed-in` 与完整模型列表，并在会话结束时回收整个子进程组，不留孤儿进程。
3. 设置页和首次引导页 `AgentPanel` 均不再渲染「已安装 X / 已知 Y」状态徽章及对应文案键 `runtime.cliCountInstalled`；连接测试忙碌态 `.omx-agent-status.busy` 保留；亮色/暗色主题、桌面/窄屏下选模、下拉打开态及保存流程通过真实浏览器 E2E 验收。

## 回归验证

### Codex CLI 刷新超时回退随包清单

- 输入范围：Codex CLI 分别返回与 `--bundled` 一致的模型清单或抛出超时/命令错误，本地 `CODEX_HOME/auth.json` 分别携带有效 ChatGPT OAuth 凭据、API-Key 凭据或缺失；覆盖 HTTP 200 实时模型过滤去重及 401/重定向/超限响应。
- 性质：CLI 返回随包回退或失败时，仅在存在本地 ChatGPT OAuth 凭据时携带 `client_version` 查询账号目录接口并返回有效可见模型；缺凭据或 API-Key 模式不触发网络请求且 fail-closed 返回空数组。
- 属性用例：`plugins/plugins/omnimux/src/agents/model-source.test.js`
- 撤回后失败：撤回 `probeCodexCliModels` 的 `fetchCodexAccountModels` 回退后运行 `node --test plugins/plugins/omnimux/src/agents/model-source.test.js`，10 pass / 1 fail，`falls back to the authenticated Codex account catalog when CLI returns bundled-identical or fails` 断言实际返回 `[]`，预期 2 个实时模型。
- 恢复后通过：恢复回退逻辑后重跑同一套件，`model-source.test.js` 11/11 全部通过（另在本机实测 `scanLocalAgents()` 从 `unavailable` 恢复为 8 个 `live` 模型）。

### ACP 会话孙进程继承标准输出导致丢弃模型

- 输入范围：遵循 ACP v1 的测试 CLI 在 `session/new` 返回可用模型后派生一个 `unref()` 且继承 `stdout` 的长驻孙进程，主进程随后以退出码 0 结束。
- 性质：会话关闭阶段同时监听 `exit` 与 `close`，并以独立进程组清理整个子进程树，`probeAcpCliSession` 必须保留已发现的模型与 `signed-in` 状态且不残留孙进程。
- 属性用例：`plugins/plugins/omnimux/src/agents/acp-cli-cleanup.test.js`
- 撤回后失败：撤回 `acp-cli.js` 的进程组清理与 `exit` 监听后运行 `node --test plugins/plugins/omnimux/src/agents/acp-cli-cleanup.test.js`，0 pass / 1 fail，`ACP discovery returns models and cleans up when the CLI leaves a stdout-inheriting grandchild alive` 断言实际返回 `{ authState: 'unknown', models: [] }` 而非 `signed-in` 与模型列表。
- 恢复后通过：恢复修复后重跑同一套件，1/1 全部通过且确认孙进程已终止（本机实测 `antigravity` 与 `grok` 分别恢复返回 8 个和 4 个 `live` 模型）。

### 设置页移除状态计数胶囊并恢复 Codex 模型下拉

- 输入范围：设置页 `AgentPanel` 在暗色桌面（640px）、亮色桌面（640px）、暗色窄屏（375px）、亮色窄屏（375px）四种组合下经历首次扫描等待、未取得模型、手动重新扫描取得模型、打开真实下拉菜单并保存所选模型。
- 性质：任何扫描阶段都不渲染 `.omx-agent-status` 计数胶囊及 `已安装 / 已知` 文案；未取得模型时展示提示且禁用下拉，重扫返回模型后隐藏提示、启用不透底菜单并提交正确模型标识。
- 属性用例：`plugins/plugins/omnimux/src/client/agent-codex-models-and-status.e2e.test.js`
- 撤回后失败：恢复 `RuntimeModeSection.jsx` 中的 `showInstallSummary` 状态胶囊后运行 `node --test plugins/plugins/omnimux/src/client/agent-codex-models-and-status.e2e.test.js`，0 pass / 1 fail，真实 Chromium 断言 `#stage-dark-desktop pending: .omx-agent-status pill must be absent` 失败（实际 `1 !== 0`）。
- 恢复后通过：恢复修复后重跑同一 E2E 用例与行为套件，全部 45 项通过（Chromium 无水平溢出且零控制台报错）。
