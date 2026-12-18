# Handheld UGC, POV, and Photographic Realism

Load when a video brief involves front-camera selfies, first-person POV, candid everyday footage, period aesthetics, unretouched portraits, or reference-locked I2V prompts.

## Handheld, selfie, and POV camera contracts

Replace generic "handheld" or "selfie" labels with physical coupling between camera, body, and environment:

- **Arm-driven front-camera selfie:** camera sits at arm's length with natural wrist sway and slight perspective roll; camera motion follows the extended arm's arc rather than motorized gimbal smoothing.
- **First-person POV (observer invisible):** camera equals the observer's eyes; the observer's face and torso never appear in frame; only a hand or forearm may enter from the lower edge to interact with the subject or props; organic breathing and walking sway with zero cuts.
- **Mirror selfie framing:** camera trajectory mirrors the visible handheld phone's tilt, height, and distance inside the reflection; lock lens focal length and preserve natural room reflections.
- **Arm's-reach follow-cam:** eye-level or slight chest-level tracking at walking pace; proximity changes come from physical steps rather than digital zoom.
- **Fixed-camera subject-driven approach:** camera stays stationary at eye or chest level; scale change comes from the subject leaning toward the lens without triggering extreme wide-angle facial distortion.

## Photographic realism packs (anti-AI-slop)

Never rely on empty quality tags (`photorealistic`, `4K`, `ultra-HD`, `stunning`, `cinematic`). Choose one concrete optical and material register when realism is desired:

1. **Smartphone everyday UGC**
   - Standard phone dynamic range with mild shadow sensor grain under practical room, store, or street light.
   - Matte natural skin without glossy plastic sheen or heavy beauty smoothing; visible subtle skin texture, lip lines, and stray hairs.
   - Subtle natural auto-exposure adjustment when turning between shaded and sunlit zones.
2. **Event flash and editorial close-up**
   - Directional on-camera or venue key light paired with 2 to 3 brief flash bursts across the clip, producing transient highlight lift and crisp eye catchlights.
   - Shallow depth of field isolating unretouched facial micro-texture (subtle pores, fine under-eye creases, natural brow hair, loose edge strands) against defocused ambient lights.
   - Keep background signage and venue reflections out of focus without readable brand text.
3. **Period film and low-saturation documentary**
   - Muted, low-saturation palette anchored by period-authentic practical light sources (tungsten bulb, CRT glow, winter dawn fog, oil lamp).
   - Fine organic grain plus tangible atmospheric carriers: visible cold breath vapor, slowly rising smoke or steam, wind-rippled sheer curtains, wet pavement speculars.
4. **Blue-hour and ambient natural light**
   - Cool ambient sky or window key with soft bounce fill from snow, water, or pale stone; preserve shadow detail while isolating warm practical accents (distant windows, streetlamps) in the background.

## Micro-expression and living presence

- Require continuous subtle motion: natural blink cadence, visible chest breathing, micro gaze shifts tied to head turns, and gradual mouth or brow transitions.
- Prohibit holding a frozen posed smile across the whole clip, exaggerated theatrical expressions, or snapping into a blank static stare at the end.
- End handheld clips in subtle ongoing life (slight breath, soft hair settle, ongoing micro-gaze) rather than a stiff freeze-frame unless an explicit hold is requested.

## Reference-locked I2V separation

When a reference image or first frame establishes appearance:

- Lock visual identity once up front: preserve face structure, hair, outfit, accessories, and room geometry from the reference frame.
- Name fragile invariants explicitly when action stresses them (collar or neckline position, hat/scarf drape, held prop staying in hand, fixed room layout).
- Spend the rest of the prompt on camera path, action endpoints, micro-expressions, lighting transitions, and timing; do not pad prompts with repetitive multi-paragraph appearance inventories that compete with motion tokens.
- If a user requests an identity-consistent I2V generation workflow without supplying a reference image, recommend locking a first-frame image first rather than relying purely on text across shots.

## Composable anti-artifact negative sets

Select only relevant exclusions (placed in a dedicated negative-prompt field when supported, or concise constraint clauses otherwise):

- **Skin and identity:** airbrushed plastic skin, heavy beauty filter, glossy oil-sheen skin, face drift, identity morph, deformed fingers, warped hand anatomy.
- **Motion and camera:** unintended slow motion, rubbery limb warping, robotic loop jitter, unrequested zoom drift, abrupt jump cuts.
- **Overlays and magic artifacts:** burned-in subtitles, watermarks, logos, readable background text, stickers, cross-dissolve sparkles, magic glow particles.
