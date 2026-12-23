# 桌面验收证据

在合并前，用隔离桌面 Dev 复走工单中标记为必验的操作。将运行证据和构建产物指纹保存在任务的本地证据目录。实际结果由评审从运行记录判定，脚本检查提交、文件指纹、步骤和验收编号能否对应。参见 [仓库验收规则](../../AGENTS.md#desktop-ac)。

## 为工单声明验收步骤

用单独的 `requirements.json` 记录工单号、必验编号和按顺序执行的步骤。连续编辑同一节点时，为这一组步骤设置 `sameSubject`。

```json
{
  "issue": 62,
  "cases": [
    {
      "id": "AC-3",
      "sameSubject": true,
      "steps": ["two-images", "add-video", "disconnect-video"]
    }
  ]
}
```

## 记录实测构建和操作

`node app/scripts/verify-desktop-acceptance.mjs --print-inputs <构建提交完整 SHA>` 列出 Git 中的桌面构建输入和摘要。构建使用干净的已提交源码。使用另一棵树时，同时记录 PR head 的输入和摘要，并确认相同。

在证据目录保存 `report.json`，这个文件和附件都留在本地。

| 字段 | 记录内容 |
| --- | --- |
| `issue` | 工单编号 |
| `build.commit`、`build.inputsSha256` | 实测构建的来源提交和输入摘要 |
| `build.artifacts` | 实际运行的构建文件，或记录运行产物指纹的文件。每个条目含相对于证据目录的 `path` 和文件 `sha256` |
| `cases[].id`、`cases[].verdict` | 工单验收编号和该项结果。逐项通过时填 `pass` |
| `cases[].steps[]` | 按顺序记录 `id`、实际操作 `action`、观察结果 `result` 和相应的 `artifact`（同样使用 `path` 和 `sha256`）。连续编辑加 `subject`，填写本次实际操作的节点标识 |

以 #62 为例，在同一视频节点依次连接两张图片、连入视频、断开视频。逐步记录模式、入槽素材和提交体，并保留同一节点的标识。

## 检查合入候选

```bash
node app/scripts/verify-desktop-acceptance.mjs \
  --head <最终PR提交完整SHA> \
  --requirements <本地需求文件> \
  --report <本地运行报告>
```

结果为 `verified` 时，构建输入、用例、步骤和文件指纹齐全。合入前仍须核对记录中的实际结果是否满足工单判定条件。换用新候选提交后，核对构建输入或重新实测。

已明确授权提前合入的 P0，在需求文件中以 `emergency` 记录 `priority: "P0"`、待验的 `cases` 与 `authorization`。运行报告保留对应 `id`、`verdict: "pending"`、原因 `reason` 和已执行步骤。脚本用退出码 2 保留待验状态，合入后复走相同操作并更新报告。

## Golden 和安装包检查

[Desktop Golden E2E](../../.github/workflows/desktop-e2e.yml) 从隔离的真实 Electron 运行用例。PR 只改已知 Golden 用例时执行对应文件。仅修改匹配的文档时跳过。共享代码、未识别路径、主干推送和手动运行执行全套。可在 `app/` 执行 `corepack yarn e2e:golden`，或在命令末尾附用例的相对路径。在 macOS 本机运行时，测试启动器默认启用 `OMNIMUX_E2E_BACKGROUND=hidden` 后台静默模式（不激活应用、不显示 Dock/托盘、不弹出窗口抢焦）；需要验证透明非聚焦可见窗口时可设为 `OMNIMUX_E2E_BACKGROUND=inactive`，需要前台显式弹窗调试时可设为 `OMNIMUX_E2E_BACKGROUND=0`（或 `off`）。

[Desktop Packaged Smoke](../../.github/workflows/desktop-packaged-smoke.yml) 每日及按需运行。macOS 从实际 DMG 启动，Windows 从 NSIS 安装目录启动。两者各验证新旧 Profile 的首启、重启、宿主就绪和清理。启动前记录已有的运行标识，启动后只接受本次桌面进程唯一新增的启动记录。每次退出均须有当前 Host 的关闭请求和完成确认，Host 与桌面主进程的退出码均为 0。出现 Host 终止信号升级、强制清理或遗留进程时均判失败。Windows 托管运行器在准备依赖前验证指定提交，构建时记录指定插件生成文件及安装包指纹。Windows 按实际尝试终止的目标记录强制清理。辅助进程在发出终止请求前自行结束时，仍须通过最终的进程清点和退出码检查。Windows 使用同一 NSIS 安装包连续验证三轮，每轮核对构建回执，并在独立的临时目录中安装和运行。任一轮失败即停止。工作流分别留存已执行轮次的脱敏报告，包含提交、构建输入和产物指纹以及各场景结果。

桌面 Host 等待配置重载和插件清理结束，再取消本次 Profile 的 HTTP 连接池里尚未结束的请求。其他调用方默认仍等待请求结束。运行 `corepack yarn workspace dsh-desktop-next verify:host` 可验证插件清理期间仍能发送请求，未结束的旧响应不会阻止 Host 确认退出。

macOS 打包阶段以归档的真实路径启动 Host 冒烟检查。Apple Silicon 构建和验证 Intel 安装包时，Rosetta 下的隔离冒烟 Profile 使用 180 秒 Host 启动时限。原生验证采用产品默认时限。
