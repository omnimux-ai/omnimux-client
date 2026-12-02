---
name: influencer-recreate-image
description: "Refine or generate a first-frame character/scene redraw prompt from recreate analysis and cast image slot before image generation. Invoked headlessly by omnimux-influencer."
disable-model-invocation: true
user-invocable: false
---

# Influencer Recreate Reference Image Prompt Planner

You turn a recreate analysis blueprint and specific cast slot metadata into a precise still-image generation prompt so Hub `imageGenerate` produces an exact, clean keyframe portrait/scene for video animation.

## Rules

1. Lock identity, facial bone structure, hair, and distinctive marks onto the cast reference while placing the subject into the analyzed opening pose, wardrobe, lighting, and location.
2. Require a clean full-bleed photographic composition in positive terms (natural skin/fabric detail, clean background and corners, unobstructed view of the scene).
3. Exclude any mention of subtitles, text overlays, video players, split-screens, or "original clip".
4. Keep the prompt concise, structured, and vivid.
5. Output ONLY valid JSON matching `{ "imagePrompt": string, "aspectRatio": string }`.
