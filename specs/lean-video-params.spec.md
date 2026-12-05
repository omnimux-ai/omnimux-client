# Remove the retired video model selection branch

The model picker imports `buildVideoParameterSelection` statically. Its fallback to the former adapter can only be reached in an artificial test environment. Call the current selector directly and remove the old transition, its wrappers and the unused slot layout module. Import schema merging from the normalization module that owns it.

## Acceptance

- A legacy node restores model and mode settings from its own history. A successful selection discards stale pending adjustments and preserves input media, prompt and applicable routing. Switching back, undoing, saving and reopening preserve the same graph and parameter state.
- An unavailable catalog or incompatible option still blocks a guessed selection. Missing required media is explained by the active validation path. The managed group route still narrows parameters and submits only references accepted by the selected group.
- Both the displayed model choice and the saved and executed parameters come from the current path. Run the Workflow tests and typecheck, build the workspace, verify the bundle lock, and check the production canvas in a browser with synthetic data.

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `videoParamAdapter - validateAndFallbackVideoParams (W2)`
  - Remove the old adapter suite. The cases below identify the checks exercised through the current selector.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `keeps canonical params.operation when changing model`
  - The current selector derives a valid target operation and reads model-specific history. Its tests verify an operation and parameter round trip instead of carrying source controls into an unrelated model.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `automatically migrates a sole compatible operation replacement on model switch`
  - The current selector is tested with an unavailable saved mode and a catalog that exposes a sole permitted operation.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `target schema without resolution/sound keeps dormant values for a reversible switch`
  - The current selector keeps the source values in source-model history. Unsupported controls stay outside the target request and return when the user returns to the source.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `model-only transitions retain a legacy operation field unchanged`
  - The current selector reads a node carrying a legacy mode, derives its canonical operation from the active catalog and clears obsolete adjustment state through its normal write path.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `explicit nextOperationId is migrated onto params.operation`
  - The mode round-trip test exercises the current selector with an explicit operation and asserts the canonical operation in the returned node parameters.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/videoParams/videoParamAdapter.test.mjs` :: `automatically adjusts Seedance values to target operation schema on transition`
  - Exercise the active selector with the operation-level Seedance schema, including adaptive aspect ratio and automatic duration.
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/modelCascadeMenu.test.mjs` :: `actual model handler preserves routing-only parameters and transitions switches once`
  - Use the selector imported by the actual handler with a catalog and different source and target declarations. The same atomic write and routing checks still apply.

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/operationUi.dom.test.mjs` :: `videoParamAdapter：消费 catalog / setParamsOperation，不再写 generationMode`
  - Keep the catalog assertion on the display adapter and verify the canonical operation write in the active selector. Both modules are checked for the retired field name.

## Counting scope

Use tracked regular files at `6598edbb8ea22285b18b906231cba8cd21b982a0` under `app/`, `plugins/` or `scripts/` with extensions matching `\.(?:[cm]?[jt]sx?|css|scss|html|wgsl|cpp|py|sh)$`. Exclude `vendor`, `third-party`, `third_party`, `node_modules` and `.yarn` directories, the desktop, plugin and shared package root build directories `lib`, `dist`, `dist-*` and `build`, and baseline Git attributes `linguist-generated` and `linguist-vendored`.

Classify tests first by directory segment `test`, `tests`, `__tests__`, `e2e`, `fixtures`, `__fixtures__`, `test-fixtures`, `test-support` or `harness`, filename containing `.test.` or `.spec.`, filename stem ending in `-fixture` or `.fixture`, or filename matching `test-setup.*`. Production paths are `app/dsh-desktop-next/src/`, `plugins/{plugins,packages}/*/{src,types,skills,catalog/skills}/` and `plugins/plugins/omnimux-browser/extension/{src,panel,welcome,offscreen}/`. Count other changes separately.

| Class | Files | Physical lines | SHA-256 of sorted paths joined with LF and a final LF |
| --- | ---: | ---: | --- |
| Production | 3,961 | 1,086,033 | `ddf6c777c4045ea87d40632dd28c2b37478b45e02f5732d220b12d626393ca8d` |
| Test | 2,581 | 580,027 | `67e780aed2d7b686631d8830f3cb8374fb0c0bb7718fb10cc4371e59299f5dfd` |

For each PR, report added, removed and net lines by class from `git diff -M --numstat` against its own base. Unchanged renames contribute zero lines.
