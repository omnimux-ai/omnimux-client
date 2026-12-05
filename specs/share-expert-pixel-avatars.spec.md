# Share expert pixel avatar generation

The Hub, expert market browser and expert market Host have equivalent deterministic avatar generation and pixel data. Share one dependency-free implementation in `dsh-ui-kit/pixel-avatar`. Bundle it into the existing two browser outputs and into the Market Host’s private avatar module. Market Host must load with an installed UI kit that does not export the new subpath.

## Acceptance

1. Compare SVG data URL bytes against the existing output for built-in experts and old aliases at the consumers' sizes.
2. Verify the packaged Market list still returns `avatar`, honors recorded custom images and generates the current fallback. Open expert cards and switch presets in the composer, including a broken custom image and its initials fallback.
3. Build and load the Market package with no reliance on the local shared package’s new subpath at runtime. Check the worktree browser with the expert card and preset menu open in light and dark themes and at a narrow width.

Record added, deleted and net production and test lines separately from build scripts and generated output.

## 旧标准变更

- `plugins/plugins/omnimux/src/client/agent-market-avatar-convergence.test.js` :: `内置 Agent 预设在输入框与专家市场生成的头像完全 1:1 逐字相等`
  - 原断言比较输入框的预设名称与 ID，然后将结果与同一份 Hub 生成器比较。合并后保留前者，将后者换为从合并前输入框记录的 SVG data URL 摘要，避免共享实现发生同步变化时检测失效。专家市场在实际客户端和 Host 入口分别检查其原始摘要。
