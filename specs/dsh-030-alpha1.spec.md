# DSH 0.3.0-alpha.1 and plugin compatibility

Tracks [#845](https://github.com/omnimux-ai/omnimux-client/issues/845). Baseline [#485](https://github.com/omnimux-ai/omnimux-client/pull/485) pinned 0.2.3-alpha.2. Use the official [0.3.0-alpha.1 release](https://github.com/deepseek-ai/deepseek-harness/releases/tag/dsh-v0.3.0-alpha.1) and its [upgrade guides](https://github.com/deepseek-ai/deepseek-harness/tree/741a7ae1a55f760398cf93ae3fd9dbd97cb07e90/docs/upgrade-guide). The [AA change](https://github.com/anywhere-labs/Agents-Anywhere/pull/1029) covers the new projection format. The [sidebar release](https://github.com/omdsh-dev/DSH-better-sidebar/blob/168ac3443194e1e65f6e84fa17e489455cdd1b95/package.json) targets an older host and requires a verified local build.

## 假设

The 0.3 host needs a single shared React 19 renderer per tree, SessionStore and SessionData providers, a native tool registry, matching Cordis peers, and compatible desktop patches. The two Bots release guards depend on the actual workspace slots. Plain package discovery cannot show whether lazy services or real UI actions work.

## 验收标准

Build from the exact official tag and verify package digests, patch coverage, plugin layers, documentation and lockfiles. Check all 15 local bundles plus Better Sidebar in isolated Electron, including launch, tool execution, restart with old data, layout, settings, onboarding, permissions, and a user action per plugin. Keep the normal release tier composition. Use synthetic data and local service fixtures only.

| Group | Required observations |
| --- | --- |
| Core, sidebar, Bots | session with a completed file tool, panel state across switches and restart, task dispatch and isolation |
| Assets, products, inspiration, workflow, Clip | import, persisted product and collection, save and reopen canvas, mock node execution, local edit and export |
| Browser, viewer, video | extension round trip to a local page, display a file, inspect a generated thumbnail |
| Market, analytics | local fixture install, disable and remove, opt-in event delivery to a loopback receiver |
| Influencer, social, TikTok selection | persisted character, offline account draft, sample selection import, filtering and deduplication |

## 证伪方式

Reject missing bundles, wrong release hashes, duplicate host modules, inactive required rows, stale session state, hidden runtime errors, unexpected skips, or use of a different host. Verify the committed build in isolated Desktop before merge and the merged build in Dev before accepting a recoverable upgrade. No production rollout.
