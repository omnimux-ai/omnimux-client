# Clip 导出 AAC 音频预热探针窗口越界修复

## 背景与根因

`omnimux-clip` 升级 `mediabunny` 至 `^1.66.8` 后，`AudioBufferSource` 内置的 `AudioEncoderWrapper` 会自行探测 AAC 编码器 priming 延迟并从编码包时间戳中减去该偏移量；`IsobmffMuxer` 见首个音频包时间戳为负值，会写入单条 `edts`/`elst`（`entryCount = 1`、`mediaTime >= 0`、`mediaRate = 1.0`）裁剪前导预热帧。由此引发两处串联故障：

1. `audio-priming.ts` 中的 `measureAacEncoderPriming` 通过 `AudioSampleSink` 读取探针 MP4 时，直接用 `Math.round(sample.timestamp * sampleRate)` 计算写入下标；`isobmff-demuxer` 与 `AudioDecoderWrapper` 保留了 `elst` 产生的负时间戳，导致下标小于 `0` 并在 `clip_export` 启动阶段立即抛出 `Audio timing probe exceeded its sample window.`（外层封装为 `[export-encode-failed]`）。
2. 即使绕过探针阶段，`webcodecs-backend.ts` 在 `finalize()` 调用 `applyMp4AudioTiming` 时仍无条件拒绝任何已包含 `edts` 的音频轨，会抛出 `MP4 audio already contains an edit list.`。

## 修复方案

- 在 `mp4-audio-timing.ts` 中抽取共享的 top-level box 与单条 `edts`/`elst`（version 0/1、`entryCount === 1`、`mediaTime >= 0`、`mediaRate === 0x00010000`）解析校验，新增 `readMp4AudioEditOffsetSeconds(mp4Bytes)`。
- 在 `audio-priming.ts` 中读取探针 MP4 音频轨的 `elst` 前导偏移秒数并加回 `sample.timestamp`，在原始媒体时间轴上测量真实 AAC priming 延迟，同时保留窗口越界严格校验（真正越界的样本仍抛错）。
- 在 `applyMp4AudioTiming` 中，若音频轨已携带上述单条 priming 裁剪 `edts`/`elst`，则原地替换为基于实测 priming 与真实 `audioFrames` 的权威 `elst`（同时同步 `tkhd`/`mvhd` 时长以裁剪尾部填充）；无 `edts` 时保持原追加行为；遇多条 `elst`、空段（`mediaTime < 0`）、非 `1.0` 速率或重复 `edts` 时继续 fail-closed 报错。

## 兄弟路径排查

- `aac-surround-order.ts`：已使用 `Math.max(0, Math.round(sample.timestamp * sampleRate))` 且分析区间位于 `[0.25s, 0.75s]`，不受前导负时间戳阻断。
- `decode-audio-streaming.ts`：已使用 `Math.max(0, Math.round(sample.timestamp * sampleRate))` 截断前导预热样本。
- `extract-audio-stream.ts`：已通过 `normalizeAudioPacketForMux` 归一化负 PTS 预热包。
- `mediabunny-engine.ts`：波形抽样使用 `samplesAtTimestamps(0..duration)`，不依赖首包非负下标。

## 回归验证

### AAC priming 探针与 MP4 edit list 兼容性

- 输入范围：使用真实 `mediabunny@1.66.8` 封装的 AAC MP4/MOV（含 `48000 Hz` 与 `44100 Hz`、单声道与双声道、`muxPrimingSamples` 为 `0 / 1024 / 2112 / 3136`、混流器偏移与真实 priming 不一致、以及含视频轨的 `9.6s` 双轨 `moov`），并覆盖多条 `elst`、`mediaTime = -1` 空段、非 `1.0` 速率、重复 `edts`、`mdat` 64 位扩展头与真正越界样本（`actualPrimingSamples = 9000`）。
- 性质：`getAacEncoderPriming` 在原始媒体时间轴上准确返回真实 priming 样本数且不触发 `Audio timing probe exceeded its sample window.`，对真正越界样本仍抛错；`applyMp4AudioTiming` 原地替换单条 v0/v1 `edts`/`elst` 并同步 `tkhd`/`mvhd` 裁剪尾部填充，无 `edts` 时照常追加，经真实 `mediabunny` 解复用器回读首包负时间戳与补丁一致，对不受支持的 edit list 结构均 fail-closed 报错。
- 属性用例：`plugins/plugins/omnimux-clip/src/client/audio-priming.test.js`
- 撤回后失败：在 `plugins/plugins/omnimux-clip` 运行 `node --test src/client/audio-priming.test.js`，修复前 5 项用例中 4 项失败：`getAacEncoderPriming` 抛出 `Error: Audio timing probe exceeded its sample window.`，`applyMp4AudioTiming` 抛出 `Error: MP4 audio already contains an edit list.`，其余 2 项因尚未导出 `readMp4AudioEditOffsetSeconds` 失败。
- 恢复后通过：同一命令 `node --test src/client/audio-priming.test.js` 全部 5/5 通过（退出码 0）。
