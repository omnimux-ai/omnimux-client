# 网页读取默认模型与超时升级

## 背景与目标

`POST /v1/reader` 服务端已提供中性规范模型名 `web-reader-v1`（旧名 `jina-reader-v1` 仍保留服务端透明兼容）。客户端 `omnimux_page_fetch` 切换默认模型至 `web-reader-v1`，并将默认请求超时由 `15_000` ms 调整至 `30_000` ms，为慢页面与服务端主备切换预留充足窗口。

## 改动范围

- `plugins/plugins/omnimux/src/reader/client.js`：`READER_MODEL` 设为 `web-reader-v1`，`DEFAULT_READER_TIMEOUT_MS` 设为 `30_000`。
- `plugins/plugins/omnimux/src/reader/mount.js`：同步工具描述文案中的模型名与标题。
- `plugins/plugins/omnimux/README.md`：同步默认模型说明并标注服务端兼容旧别名 `jina-reader-v1`。
- `plugins/plugins/omnimux/src/reader/fetch.test.js`：更新请求体与返回值模型断言，并断言 `DEFAULT_READER_TIMEOUT_MS` 为 `30_000`。

## 旧标准变更

- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `POSTs /v1/reader as JSON and parses text/plain markdown`
  - 原断言：请求体 `model` 与返回对象 `model` 均等于 `jina-reader-v1`。
  - 变更理由：服务端已完成网页读取接口规范化，客户端默认请求应使用中性模型名 `web-reader-v1`；旧名 `jina-reader-v1` 由服务端继续兼容以保障既有版本可用。
  - 新期望证据：断言 `READER_MODEL === 'web-reader-v1'`、`DEFAULT_READER_TIMEOUT_MS === 30_000`，请求体与返回对象 `model` 均为 `web-reader-v1`；线上 `POST /v1/reader` 已实测 `web-reader-v1`（markdown/json）与兼容别名 `jina-reader-v1` 均返回 HTTP 200。
