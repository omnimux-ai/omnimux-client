# Beat Timing, One-Take Transitions, and Audio Contracts

Load when a video brief needs second-by-second action pacing, BPM choreography, physical one-take transitions, multi-clip continuity, or explicit silent vs synced-dialogue audio rules.

## Zero-wait starts and beat-coded timelines

- **Action at `0.0s`:** start visible motion, expression change, or camera movement immediately at frame zero; avoid dead 1 to 2 second static holds unless intentional stillness is the premise.
- **Contiguous logical beats:** divide clips into non-overlapping intervals spanning `0s` to `Ns` (typically 3 to 6 logical beats for a 5 to 10 second clip). Keep each beat compact so the prompt stays well within model attention limits instead of generating bloated frame-by-frame dumps.
- **Per-beat contract:** each beat specifies time span, primary motion with a concrete physical endpoint, gaze or expression change, and camera state.
- **Speed discipline:** lock natural `1x` real-time speed throughout unless a specific tail interval explicitly calls for slow motion (for example, `7s to 10s` landing beat).

## BPM choreography and secondary motion inertia

- Anchor rhythmic movement or upper-body dance to an explicit tempo (for example, `130 BPM` to `140 BPM`), pairing crisp stops on strong beats with quick, fluid releases on off-beats.
- Couple primary stops with delayed secondary physics: hair swing lag, sleeve or hem settle, and shoulder recoil over a defined fraction of a second.
- Lock stance and framing boundaries when needed: state fixed foot placement, stable pelvis or upper-body framing, and varied non-looping arm phrases instead of repetitive mechanical cycles.
- Keep garment invariants intact during rapid motion (fixed neckline, sleeves, or accessories with no wardrobe clipping).

## Physical one-take transitions

Prefer optical or physical transitions over generic dissolves:

- **Whip-pan or camera-spin cut:** name the exact trigger timestamp (for example, `2.0s to 3.0s`), rapid rotational or lateral swing with natural motion blur sweeping across ground, sky, or foreground, resolving cleanly into the new framing on beat.
- **Physical occlusion hidden cut:** route a foreground element (doorframe, pillar, raised hand, coat hem, or hair flip) past the lens at a specified second so natural motion blur conceals an outfit, lighting, or location change while preserving face structure and shared room geometry; explicitly forbid cross-dissolves, flash fades, or magic particles.
- **Rack-focus reveal:** start softly defocused on foreground texture or silhouette, pull sharp focus onto the subject's eyes during a head turn or reveal beat, and hold crisp eye focus through the close.

## Multi-clip continuity

When a narrative exceeds a single clip's duration budget, structure it as numbered segments sharing continuity anchors:

- Carry forward consistent camera height, color temperature, weather/lighting direction, and motion vector across segments.
- Name intentional structural cuts explicitly (for example, windshield POV in segment 1, wide establishing aerial in segment 2, return to windshield POV in segment 3) so transitions feel motivated.

## Dual-mode audio and native dialogue contracts

For models with native audio capability, declare audio behavior explicitly instead of leaving it ambiguous:

### Mode A: Silent or ambient-only (default unless speech is requested)

- State zero speech, zero voiceover, zero singing, and no lip-sync mouth movement.
- Specify non-verbal mouth state (closed, relaxed, subtle natural breathing or soft closed-lip smile).
- Choose either pure silence or light diegetic ambient sound (wind, footsteps, rain, fabric rustle) with no background music unless requested.

### Mode B: Native synced dialogue (when spoken lines are requested)

- **Duration-budgeted lines:** keep spoken script proportional to clip duration (roughly 2.5 to 4 Chinese characters or 2 to 3 English words per second, leaving brief natural pauses between sentences) so delivery never rushes or truncates.
- **Voice and sync contract:** specify language, accent neutrality, tone, pace, single consistent speaker voice, and strict lip synchronization without swallowed syllables, repeated words, or ad-libbed lines.
- **Pacing across the clip:** distribute lines across the timeline to avoid several seconds of awkward silent staring after finishing early, and avoid prematurely clamping the mouth into a posed smile before the final word ends.
- **Track isolation:** exclude background music, narrator voiceover, and burned-in subtitles unless explicitly requested.

When adapting a prompt for silent-only video models, omit Mode B audio lines and record that adaptation in the output assumptions.
