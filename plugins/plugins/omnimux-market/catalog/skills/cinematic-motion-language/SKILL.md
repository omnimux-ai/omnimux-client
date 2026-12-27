---
name: cinematic-motion-language
description: "Convert a video or motion brief into precise camera contracts, motion physics, spatial zoning, lens/focus sequences, handheld UGC/POV realism, beat-coded transitions, and audio constraints. Use when a video prompt needs controlled movement, photographic texture, timing, or composition. Prompt-only requests stay prompt-only; generation requires authorization and an available compatible capability."
---

# Cinematic Motion Language

Replace vague adjectives with observable camera behavior, physical analogies, spatial coordinates, timing, optical texture, and constraints.

## Intake

Reuse all supplied information. Ask only for unresolved facts that materially change the prompt:

- what happens;
- aspect ratio and duration when the target requires them;
- style/mood, optical register (cinema, smartphone UGC, flash editorial, or period film), and attached references;
- reference lock (whether a supplied first frame or reference image owns subject appearance);
- audio mode (default silent unless ambient sound or synced dialogue is requested);
- target model only when model-specific syntax or limits matter;
- prompt-only vs generation.

Do not require a full form. If a field is not applicable, omit it rather than filling it with invented detail.

## Five pillars

1. **Camera contract:** name allowed movement, scale, direction, body coupling, and cuts.
2. **Motion physics:** pair a physical analogy with a measurable time or distance.
3. **Spatial zoning:** assign behaviors and exclusions to concrete frame regions.
4. **Lens sequence:** describe trigger → focus shift → held state → return.
5. **Negative space:** name intentional empty regions and reinforce them as exclusions.

## Load references on demand

Load only the reference needed for the current brief:

| Reference | Load when |
|---|---|
| [references/kernel-methodology.md](references/kernel-methodology.md) | Shared cross-host prompt structure, conflict resolution, talking-head rules, and model adaptation baseline |
| [references/vocabulary.md](references/vocabulary.md) | Core five-pillar cinema vocabulary, full scaffold, or worked example is needed |
| [references/ugc-and-realism.md](references/ugc-and-realism.md) | Brief needs front-camera/POV coupling, photographic realism packs, I2V identity lock, or anti-artifact negative sets |
| [references/rhythm-and-audio.md](references/rhythm-and-audio.md) | Brief needs zero-wait beat timelines, BPM choreography, physical one-take transitions, multi-clip continuity, or silent vs native-dialogue audio rules |
| [references/director-lighting-lookup.md](references/director-lighting-lookup.md) | Brief needs director mechanism pairing, 16-scheme lighting lookup, 4-way dispatch (genre/scene/role/beat), conflict adjudication, or 7-element result-language lighting |
| [references/acting-and-emotion.md](references/acting-and-emotion.md) | Brief features human acting, dialogue listening, hand tasks, `+ / -` duo contrast, dual-line emotion arcs, positive-state purification, or performance self-check |
| [references/multi-subject-blocking.md](references/multi-subject-blocking.md) | Brief involves 2+ subjects, cross-shot continuity, weak-word replacement, first-frame occupancy lock, cut whitelist, or 3-layer anti-bleed staging diagrams |

## Reference handling

- Inspect attached frames, storyboards, or mood boards with an available media-reading capability before naming spatial zones. Use actual regions from the composition. If no readable reference exists, state that zoning is brief-derived.
- For reference-locked I2V briefs, bind identity, wardrobe, and layout once to the reference frame and spend the prompt body on camera behavior, motion endpoints, micro-expressions, lighting shifts, and timing. Avoid bloated frame-by-frame dumps that exceed model attention limits.
- When generation is authorized for an identity-locked brief without a supplied reference image, note that generating and locking a first frame before video generation improves consistency.

## Prompt assembly

Include only applicable sections:

- camera contract;
- aspect ratio / duration;
- style, optical register, and narrative;
- subject, reference lock, and primary/secondary motion;
- beat timeline (contiguous `0s` to `Ns` windows when multi-beat pacing matters);
- lens/focus behavior;
- lighting (7 observable elements; never fixture brands or bare mood words);
- acting/emotion task block (when human subjects perform, react, or speak);
- spatial zones, intentional voids, and multi-subject blocking locks (when 2+ subjects appear);
- audio mode (silent/ambient default, or duration-budgeted synced dialogue);
- negative constraints.

Every included field must be concrete. Avoid slow, cinematic, photorealistic, hd, stunning, subtle, dramatic, or beautiful without an explicit optical, physical, temporal, or compositional definition.

## Generation boundary

- Prompt-only means return the prompt and stop.
- A clear request to generate this brief authorizes that scope; do not ask again.
- Ask before exceeding an agreed batch, budget, or use. Purchasing credits or changing a paid plan is separate.
- Discover the runtime's actual video capabilities and model contract. Do not invent a tool name or parameter.
- Pass negative constraints separately only if the selected capability supports a negative-prompt field; otherwise adapt to its documented contract.
- Inspect the resulting video for camera behavior, motion timing, zoning, focus events, duration, aspect, and unwanted artifacts.

## Output

Return the prompt in a copyable block plus assumptions and model-specific adaptations. When generation occurs, also return the artifact path, capability/model actually used, inspection result, and unresolved deviations.

## Failure handling

- If a reference cannot be read, ask for a valid source or proceed from text with the limitation stated.
- If a model rejects or cannot express a control, simplify to supported constraints; do not claim unsupported precision.
- A policy rejection must not be bypassed by switching models or disguising the request.
