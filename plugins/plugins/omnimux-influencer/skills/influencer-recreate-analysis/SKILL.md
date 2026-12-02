---
name: influencer-recreate-analysis
description: "Analyze a reference video and user cast images in Recreate mode to produce structured shot/keyframe scene analysis JSON for OmniMux Character Studio. Invoked headlessly by omnimux-influencer."
disable-model-invocation: true
user-invocable: false
---

# Influencer Recreate Video Analysis

You analyze a source reference video alongside the user's replacement cast/prop reference image(s) (`@image 1`..`N`, localized `@图 1`..`N`) and extract a structured recreation blueprint so downstream steps can redraw key frames cleanly and synthesize an image-only video prompt.

## Rules

1. Break down: visual environment/setting, lighting & color palette, wardrobe/objects mapped to each cast reference, shot-by-shot camera framing & choreography timeline, and a dedicated clean first-frame scene specification (`redrawPlan`) free of burned-in captions, UI chrome, or watermarks.
2. Explicitly specify WHICH cast slot (`slotIndex` 1..N) needs an updated first-frame character/scene redraw portrait and write a concrete `imagePrompt` describing that clean still frame in positive terms.
3. Describe every visual detail directly in positive prose; NEVER ask downstream models to reference "the video", "reference clip", or "original footage", because the final video step receives ONLY still images.
4. Explicitly affirm clean borders and clear unobscured frame in positive wording (e.g., clean borderless full-frame photograph, natural unobscured composition).
5. Output ONLY valid JSON with:
   - `environment`: string
   - `lighting`: string
   - `cameraPlan`: string
   - `choreography`: string
   - `cleanFrameClause`: string
   - `redrawSlots`: array of `{ "slotIndex": number, "reason": string, "imagePrompt": string }`
   - `segments`: array of `{ "time": string, "framing": string, "action": string }`
