# Image Node Cloud HD Upscale (`hd_upscale`)

## Goal
Expose gateway-declared `image_upscale` capabilities from the image node floating toolbar in `omnimux-workflow` without hardcoding model IDs, leaking model-level parameters, or auto-submitting paid requests.

## Behavior
- Registers `hd_upscale` in `IMAGE_TOOL_REGISTRY` (`category: 'more'`, `placement: 'pinnable'`, `defaultPinned: false`, `order: 15`).
- Queries live `image_upscale` models via `listImageUpscaleModels(catalog)`, honoring `channelGroups` availability, BYOK exclusion, and `constraints.operations` when groups are declared, emitting canonical routing (`strategy: 'auto'`, `channelGroupId`, `allowedGroups`, `sourceType: 'official'`).
- Reads only `image_upscale` operation-level parameters (`resolution`, `outputFormat`) and never falls back to model-level `parameters`.
- Omits unset optional parameters from generated node `params`.
- Shows an explicit unavailable notice and disables confirmation when no live `image_upscale` model is available.
- Confirming creates an unsubmitted image generation node (`status: 'empty'`, `executionStatus: 'idle'`, `inputBindingVersion: 1`, `slotBindings: {}`, `autoOperationId: null`, `prompt: ''`) connected from the source image node.

## Verification
- Pure contract tests cover empty catalogs, multi-operation schema isolation, channel-group filtering and canonical routing, declared defaults, schema-narrowing pruning, validation errors, and omission of unset fields.
- Downstream planner tests verify node invariants, group expansion, and real `planCanvasInputMutation` + `validateCanvasInputSelection` binding on both plain and channel-grouped multi-operation image models.
- Workspace build, model-contract bundle gate, and pre-push checks pass with zero bare colors, backdrop blurs, or middot separators.
