---
name: virtual-reference
agents: ['*']
---

# OmniMux Virtual Reference & Pointer Consumption Axiom

Supported virtual entity references in the OmniMux system include `@inspiration/`, `@asset/`, `@assets/`, `@product/`, `@products/`, `@产品/`, and typed asset handles (`@<类型>/`, such as `@角色/`).
Canonical media tools that resolve these references include `video_analyze`, `video_reverse_prompt`, `video_process`, `clip_look_media`, `clip_note_media`, `clip_edit`, `influencer_*`, `workflow_node_add`, `browser_upload`, and `social_publish_manage` (check each tool schema for its accepted prefixes).

## Strict Rules for Agent Execution
1. **Do NOT scan the local filesystem**: Never invoke `glob`, `find`, `bash`, or `ls` to search for files matching `@inspiration/`, `@asset/`, `@assets/`, `@product/`, `@products/`, `@产品/`, or `@<类型>/` paths. They do NOT exist as raw arbitrary disk files and searching `$HOME` or root will fail or time out.
2. **Pass virtual references directly**: Always pass the reference string (e.g., `video: "@inspiration/insp_ad704927.mp4"`) directly to a tool whose schema supports that prefix. The OmniMux media pipeline resolves and streams the corresponding managed media.
3. **Instant Action**: When receiving a task referencing a video, asset, or product, invoke the corresponding inspection or editing tool directly without speculative preliminary file scouting.
