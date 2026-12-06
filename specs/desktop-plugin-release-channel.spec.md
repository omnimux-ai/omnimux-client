# 桌面安装包的插件渠道

正式包的新装和升级用户打开侧栏「更多」时只看到正式渠道允许的入口。Host 同时采用正式渠道的工具门禁。Dev 包继续显示可用的内测入口。

## 回归验证

### 正式安装包的 Alpha 菜单入口

- 输入范围：默认正式打包和 `package:dev` 两类桌面载荷，使用开发渠道构建的中枢客户端作为初始输入。
- 性质：封包前客户端与 Host 同时使用目标渠道。正式包的 Alpha 菜单为空，Dev 保留移动设备入口，源插件的标记和客户端字节保持原值。
- 属性用例：`app/dsh-desktop-next/tests/prepare-payload.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/prepare-payload.spec.ts -t 'keeps the Host and More menu'`，旧正式载荷返回 `['omnimux-device']`，预期为空。Dev 样本通过，命令退出 1。
- 恢复后通过：运行同一测试，正式载荷 Alpha 入口为 0，Dev 保留 1 个 Alpha 入口。与 Dev 打包、构建信息和渠道单测联跑共 37 项通过。

### 正式环境物化的客户端渠道

- 输入范围：一次性正式 Profile 中单独同步中枢，初始客户端内联值为 `development`。
- 性质：物化副本的 Host 标记和前端内联渠道都为 `production`，原客户端字节保持原值。
- 属性用例：`plugins/scripts/sync-release-policy.test.mjs`
- 撤回后失败：运行 `node --test --test-name-pattern 'materializes the Host and compiled' plugins/scripts/sync-release-policy.test.mjs`，副本前端实际值为 `development`，断言预期为 `production`，命令退出 1。
- 恢复后通过：同一命令通过，物化副本的两处渠道均为 `production`，原客户端未被改写。

### 打包阶段的插件构建环境

- 输入范围：在正式包和 Dev 包的打包进程中设置一个只用于测试的公证变量，让真实中枢构建入口由子进程执行。
- 性质：载荷编译继承打包所需环境，签名与公证变量限于其原有步骤。
- 属性用例：`app/dsh-desktop-next/tests/prepare-payload.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/prepare-payload.spec.ts -t 'keeps the Host and More menu'`，两个渠道的真实编译子进程均观察到测试变量，预期为缺失，退出 1。
- 恢复后通过：同一测试的两个渠道均通过，编译子进程只报告变量不存在。

### 升级时残留旧中枢安装

- 输入范围：正式桌面包升级后，Profile 中仍安装同版本或更早的中枢，包含旧版受管依赖声明、模块链接和按包名保存的配置补丁。
- 性质：已按版本拒绝本地副本时，Host 和客户端的中枢模块解析均指向安装包。入口包名继续匹配既存的配置补丁，Profile 依赖与本地文件保留。
- 属性用例：`app/dsh-desktop-next/tests/omnimux-updater/profiles-override.spec.ts`
- 撤回后失败：旧入口直接按裸包名解析时，同版本和较早版本都解析到 Profile 副本。将入口改成文件 URL 的初版在 `corepack yarn vitest run tests/omnimux-updater/profiles-override.spec.ts -t 'keeps named Hub settings'` 下跳过了两组按包名匹配的配置，均退出 1。
- 恢复后通过：与 `tests/prepare-payload.spec.ts` 联跑，在 Node 22 和 24 上各有 20 项通过。两种本地版本保留配置并加载安装包里的中枢入口及包清单，版本较新的本地中枢仍可选中。安装包冒烟覆盖实际 ESM 加载和「更多」菜单。
