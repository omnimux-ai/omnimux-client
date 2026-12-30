# 云端 R2 发布工作流对齐与实测

关联工单：#1598

## 假设

将本地发布控制面已验证的渠道解耦（`beta` 与 `stable` 复用同一份正式签名 `x.y.z` 产物）、单调灰度放量、自动 R2 快照归档、云端紧急止血回切与按渠道清缓存能力对齐到云端发布工作流（`.github/workflows/r2-publish.yml`），并将输入校验下沉至可单测的 `app/scripts/r2-publish-plan.mjs`，可确保云端每次发布先在测试渠道验证、绝不误改写正式渠道直链与插件索引，且支持云端免本地目录验签回切。

## 证伪方式

在独立工作树中运行 `corepack pnpm prepush:check --strict-research` 与全量 11 个发布守卫单测文件；合入 `main` 后用现行已签名 `2.0.44` 实跑两趟 `beta` 渠道工作流（`publish 10%` -> `rollout 100%`）。若 `beta` 发布/放量/清缓存触碰 `releases/latest/*`、`plugins/dsh-index.json` 或导致 `stable` 清单与签名字节发生任何变化，即证伪当前设计。

## 旧标准变更

- `app/scripts/release-ctl.test.mjs` :: `executePlan live lifecycle enforces single-use approvalHash replay protection and partial-failure semantics`
  原断言中 `expectedRecovery` 为 `node app/scripts/cf-purge-cache.mjs --version 2.0.45`，且 `rollout` 上传键仅断言线上 `api/desktop/v2/stable.json.sig` 与 `stable.json`；本次新增按渠道清缓存（`--channel stable`）与 R2 自动快照归档，将断言强化为同时核验 `--channel stable` 与先归档 `api/desktop/snapshots/stable/v2.0.45/stable.json.sig`、`stable.json` 再上传线上两个键，覆盖面严格增强。
