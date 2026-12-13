# Bot Inspector 分段页签桌面验收

[#864](https://github.com/omnimux-ai/omnimux-client/pull/864) 将「分段」页签限定在已有历史分段的对话。合入 DSH 核心升级后，桌面 Golden 04 在基线 `f39f9df2` 等待默认 Main Bot 的「分段」页签时超时。单段和多段分别使用实际桌面流程覆盖。[界面条件](bots-scheme-a-p0.spec.md#假设)

## 验收

- Golden 04 在新建的默认 Main Bot 上打开 Bot Inspector，校验顺序为「概览、任务、记忆、设置」。断言共四项，包含「分段」或其他额外页签均会失败。
- Golden 07 沿用现有的上下文压缩和换段流程，在第二段打开 Bot Inspector，校验顺序为「概览、任务、记忆、分段、设置」。打开「分段」，确认可见第 1 段和第 2 段，并且界面标记第 2 段为当前对话。

## 旧标准变更

- `app/dsh-desktop-next/e2e/golden/04-bots-m1-parity.spec.ts` :: `verifies AC-1..AC-5 (alpha gate, draft/ownership isolation, Main Bot team building, C16, extraDirs, SIGKILL recovery, dual themes & 390px)`
  - 原用例要求默认 Main Bot 显示「分段」在内的五项页签。
  - #864 已把显示条件限定为多段对话。预期改为精确四项，同时在 Golden 07 的真实换段结果上断言五项完整可见、分段面板可打开。
