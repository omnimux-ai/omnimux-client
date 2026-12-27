# Multi-Subject Blocking & Cross-Shot Anti-Drift Protocol

Load when a prompt or shot sequence includes 2 or more characters, recurring props across cuts, or a spatial staging reference diagram.

## 1. Root Cause & Single-Source Cure

**Why drift happens:** rewriting room geometry in fresh prose for every shot makes the model re-sample left/right order, facing angles, spacing, and landmarks from scratch on every cut.

**The cure:** define **one locked scene blocking baseline** shared across every shot inside the same location, then transmit only **delta updates** per cut:

- Lock: location landmarks, 180-degree axis line, camera side, character roster, baseline frame-third or world coordinates, torso orientation, gaze target, posture anchor, and held props.
- Per shot: copy baseline fields unchanged (`locked`) for every stationary subject. Only describe a moving subject's **start point, path/landmark crossed, end point, and duration**.
- Core rule: **without explicit motion evidence, nobody changes position, posture, or hand state.**

## 2. Twelve-Item Cross-Shot Continuity Inheritance Checklist

Verify every cut against all 12 items before issuing the next prompt:

1. Exact active cast roster (no vanishing or spontaneously cloned extras).
2. Location geometry, landmark identity, and fixed coordinate origin.
3. Screen left/right order and 180-degree axis side (cross the axis only with an explicit neutral bridging shot or visible movement).
4. Gaze target of each character.
5. Primary light direction and shadow side.
6. Wardrobe, outer layers, and accessories.
7. Visible injuries, scuffs, or stains.
8. Held props and tool state (open/closed, intact/broken, holstered/drawn).
9. Hand occupancy (exact left/right hand holding what, or empty).
10. Environmental attachments (rain sheen, sweat, dust, ash, smoke, snow).
11. Interactive object states (door open/closed, lamp on/off, chair upright/tipped).
12. Non-zero emotional and physical carry-over from the preceding beat.

## 3. Weak-Word Ban & Measurable Spatial Language

Replace ambiguous proximity fillers with concrete, measurable geometry:

| Banned Weak Word | Measurable Replacement |
| --- | --- |
| `near`, `nearby`, `beside`, `around`, `close to`, `somewhere` | "within one meter of the steel door frame", "right palm flat on the left desk edge", "feet straddling the doorway threshold", "shoulders touching the tiled wall" |

State all applicable spatial coordinates for each key subject:
- Frame position (left third, center, right third) and depth plane (foreground, midground, background).
- Physical clearance and corridors (keep `>= 0.35 m` gap between characters and solid furniture unless direct contact is intended; clear movement paths around tables, walls, and props).
- Explicit physical support (grounded feet on floor, seated firmly on bench height, leaning back on doorframe, or full jump arc with takeoff, peak, and landing surface).
- Group posture lock: reuse the exact same posture wording for unchanged characters across cuts instead of swapping near-synonyms.

## 4. Body Orientation vs Gaze Direction Separation

Torso facing and eye line are independent controls. Always specify both explicitly:

- Example: "torso angled three-quarters toward the window on screen right; head stays slightly turned; eyes locked steadily on the seated partner on screen left."
- Dialogue isolation: only the named speaking character moves their lips for the line; all other visible characters keep mouths closed in quiet active listening. Exclude unrequested off-screen narration.

## 5. First-Frame Occupancy Lock & Cut Whitelist

- **First-frame occupancy lock**: when subjects must already occupy the frame at `0.0s`, declare it plainly:
  > "Frame zero already contains all required subjects in their locked positions. Zero empty establishing beat, zero delayed entrance, immediate readable spatial layout."
- **Format decision**: default to **one continuous shot**. Use controlled multi-cut phrasing only when the brief explicitly calls for cutting, reaction coverage, detail inserts, or montage.
- **Controlled cut whitelist**: when multi-cut is requested, name each cut explicitly from `hard cut`, `smash cut`, `match cut`, `insert cut`, `shot/reverse-shot`, or `whip-pan`. Exclude unrequested dissolves, cross-fades, or sparkle transitions; carry axis, gaze, light direction, and wardrobe cleanly across every internal cut.

## 6. Three-Layer Anti-Bleed Architecture for Staging Diagrams

When supplying a simplified line-art staging diagram to lock complex multi-person geometry, block visual style bleed across all three layers simultaneously:

1. **Image layer**: thin, low-saturation single-color outlines per character with **no solid color fills** and **zero letters or text baked inside the diagram**. Keep any grid extremely faint; crop figures matching the actual camera frame (never draw a top-down blueprint when directing an eye-level shot).
2. **Text layer (positive-only connector)**: never write "no wireframe, no flat vector, no grid" inside the shot prompt, because those words summon schematic styling. Instead declare positively where style lives:
   - Identify characters by **diagram outline color** mapped to live character references (keep letter codes only in text, never drawn on the diagram).
   - State plainly: "This layout guide supplies only subject position, posture, and facing. All lighting, texture, faces, wardrobe, color grading, and environment come solely from the live scene and character references."
3. **Ordering layer**: attach the staging diagram **last**, strictly after the live scene plate and character reference images, so photographic references dominate the visual vote.

**Revision discipline:**
- When editing a staging diagram, address elements strictly by assigned outline color ("move the muted blue figure left of the sofa edge"), not by character name.
- Always regenerate a corrected diagram from the **original source frame**, never iteratively from the previous sketch, to prevent compounding line distortion.

## 7. Six-Step Drift Troubleshooting Sequence

When multi-shot results drift across cuts, diagnose strictly in order:

1. Confirm a single scene blocking baseline exists; if missing, build it first.
2. Check whether unchanged characters had their position, posture, or facing rewritten in fresh prose; revert them to exact locked baseline text.
3. Verify every moving character states start position, path/end position, and duration.
4. Confirm camera side and subject coordinates share one unified frame (not conflicting left/right viewpoints).
5. Unify any swapped near-synonym posture or prop descriptions to the exact baseline label.
6. Walk the 12-item continuity checklist above and fix the first mismatched item.
