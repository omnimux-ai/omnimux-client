# Video Node Cloud HD Upscale (`hd-upscale`)

## Goal
Expose gateway-declared `video_upscale` capabilities directly from the video node floating toolbar in `omnimux-workflow` without hardcoding model IDs or auto-submitting paid requests.

## Behavior
- Registers `hd-upscale` in `VIDEO_TOOL_REGISTRY` (`pinnable: true`, `iconKey: 'Maximize2'`, `category: 'edit'`).
- Queries live `video_upscale` models via `listCloudVideoModelsForOperation(catalog, 'video_upscale')`.
- Renders only parameters declared in the selected model's `operationParameters` (`resolution`, `resolutionLimit`, `enhanceStyle`, `scene`, `bitrateLevel`, `fps`, `bitrate`).
- Enforces mutual exclusion between `resolution` and `resolutionLimit` in both UI interaction and pure validation.
- Omits unset optional fields from generated node `params` so gateway defaults apply cleanly without synthetic minimums.
- When no live `video_upscale` model exists, shows an explicit unavailable notice and disables confirmation.
- Confirming creates an unsubmitted `video-generation` downstream node (`status: 'empty'`, `executionStatus: 'idle'`, `inputBindingVersion: 1`, `slotBindings: {}`, `autoOperationId: null`, `prompt: ''`) wired from the source video node.

## Verification
- Pure contract tests cover dynamic model discovery, schema filtering, mutual exclusion, range/integer checks, and omission of unset fields.
- Downstream planner tests verify node metadata, group expansion, and real `planCanvasInputMutation` + `validateCanvasInputSelection` binding for `video_upscale`.
- Workspace plugin build and pre-push checks pass with zero bare colors, backdrop blurs, or middot separators.
