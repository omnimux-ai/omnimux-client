# Remove retired internal plugin paths

The package exports, current client and host entry graphs, and direct call sites identify three retired paths. The inspiration composer modules are absent from the browser graph. The canvas transfer store and loopback library client are absent from all three workflow bundles. Live Hub HTTP, tool and provider interactions resolve media with `resolveExecutionPlan`.

- Remove the old inspiration DOM composer injection and blank-session detector. Keep the official new-session handoff, draft protection, attachment rollback and prepared references.
- Remove the disconnected workflow transfer store and loopback library client. Keep ComfyUI codecs, the current template action and the `assetLibrary` service used by project assets.
- Remove the unused Hub media model helper and code exclusive to it. Keep media routes, tool registration, stored-channel handling, error propagation and task resumption.

## Acceptance

1. Replicate saved inspiration with prepared reference files. Confirm the target session receives a draft without auto-submission, protects an existing draft, and can retry after an attachment failure.
2. Open an existing workflow and use its ComfyUI template. Import one selected file from a library subject and reopen the graph. Verify existing route aliases, invalid selection, missing asset and service-unavailable response.
3. Exercise the real Hub route and mounted tool seams with synthetic responses for stored settings, invalid channel, quota and timeout errors, and task resume without a duplicate submission.

Run affected package tests, the plugin build and workspace gates. Record code and test line deltas separately.

## 旧标准变更

灵感的旧用例只验证已退役的 DOM 猜测和输入写入。已保存文稿、目标会话、已有草稿保护、附件失败回滚和不自动发送由现行复刻入口覆盖。媒体的旧用例只验证已退役的模型选择器。有效模型、指定渠道、旧设置、额度与超时失败、任务续领由现行 HTTP、工具及执行测试覆盖。

- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `does not fall back to textContent after an accepted delayed insert command`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `findComposer / findSendButton`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `hits contenteditable when querySelector receives a contenteditable selector`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `prefillReplicationPrompt`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `prefills contenteditable and never clicks send`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `replaces the whole value and dispatches input`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `returns composer-missing when the field never appears`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `returns composer-rejected when an accepted command never commits`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `returns composer-rejected when the field swallows the write`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `setComposerValue`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `succeeds even when send is missing or disabled (no auto-submit)`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `uses textContent fallback only when insert command rejects`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `uses textContent fallback when insert command throws`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `uses the documented selectors`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `uses the prototype setter when present (React 18 path)`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `verifies accepted delayed full-composer selection replacement exactly once`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `waits for an accepted delayed command to commit exactly one prompt`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `writes a fake contenteditable (no value setter) so getComposerText contains inspiration_id`
- `plugins/plugins/omnimux-inspiration/src/client/composer-inject.test.js` :: `writes, focuses, moves caret to the end, and never clicks send`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `does not import market or workflow packages`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `does not treat composer textarea or workspace buttons as messages`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `hasAnySession`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `is false with no header, no treeitem, and default/empty active id`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `is true when a conversation header exists`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `is true when a sidebar treeitem exists`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `is true when getActiveSessionId is a real session id`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `is-blank-session.js isolation`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `isBlankSession`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns false when the title is not a blank pattern, scroll has 40+ chars, and a user node exists`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns false when the title is 夏日护肤 and a [data-role="user"] node exists`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns true for welcome chrome: title 夏日护肤, scroll textLen≥40, no message nodes`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns true when the conversation scroll region is missing`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns true when the scroll region is shorter than 40 chars`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns true when the session header matches 新会话 / New session / Untitled`
- `plugins/plugins/omnimux-inspiration/src/client/is-blank-session.test.js` :: `returns true when there is no document`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `explicit logical models override the main physical model`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `falls back to DEFAULT_MEDIA_MODELS when neither is configured`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `falls back to mediaChoice.activeModel when inputModel is not provided`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `falls back to runtimeKeyModel when mediaChoice has no explicit provider`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `legacy helper never claims an unverified physical model`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `legacy helper selects the modal model from same-provider records`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `parses multi-at model strings without corruption`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `prevents cross-provider activeModel leakage`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `prioritizes explicit logical model and otherwise reads the provider physical model`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `reads provider-specific models without borrowing a generic or unverified record`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `resolveEffectiveMediaModel legacy helper remains compatible`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `strips bare channel prefixes and falls back safely`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `strips channel suffix and prioritizes explicit inputModel`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `unverified records never win over a verified record without model`
- `plugins/plugins/omnimux/src/media/multi-channel-runtime.test.js` :: `validates malformed runtimeMediaProvider values`
