# Director Mechanism & Lighting Reverse Lookup

Load when choosing a directing grammar, resolving competing camera or lighting choices, or translating lighting selections into observable prompt language.

All preset identifiers below are planning controls only. Never copy preset names, camera brand names, or fixture brands into the final generation prompt; translate every decision into visible optical, spatial, luminance, and temporal results.

## 1. Twelve Director Mechanism Archetypes (Symmetric Conflict Table)

Select at most **1 primary archetype** to lock the baseline visual logic of a sequence, plus **1 to 2 borrowed dimensions** (such as pacing, palette, or lighting mood). Never pair an archetype with any entry listed in its incompatible column, and never mix incompatible pairs inside the same shot.

| ID | Six-Dimension Mechanism (POV / Space / Optics / Light / Time / Sound) | Best Fit | Incompatible Neighbors |
| --- | --- | --- | --- |
| `kubrick-geometry` | Detached system view / wide single-point corridors / deep uniform focus / even institutional light / steady unhurried glides / spare dry dialogue | Institutional satire, psychological dread, ordered sci-fi | `fincher-clinical` |
| `fincher-clinical` | Analytical observer / locked clean axes with no accidental occlusion / telephoto isolation / low-key cool flat contrast / precise track moves / crisp procedure | Crime investigation, corporate thriller, procedural suspense | `kubrick-geometry` |
| `spielberg-reaction` | Empathetic human POV / reveal watcher before spectacle / natural-to-wide clarity / expressive beam direction / escalating single-space beats / score swells on faces | Family adventure, emotional drama, awe and rescue | `nolan-crosscut`, `park-chan-wook-formal` |
| `hitchcock-suspense` | Audience knows danger first / deceptive foreground framing / crisp spatial geography / motivated shadow tension / stretched waiting pauses / quiet environmental menace | Stalking, domestic threat, locked-room standoff | `scorsese-momentum` |
| `nolan-crosscut` | Structural puzzle view / large-format spatial anchors / deep crisp vistas / high-contrast practical realism / parallel timelines converging / pulsing rhythmic drive | Rescue epics, converging crises, rule-driven sci-fi | `spielberg-reaction` |
| `wong-kar-wai-drift` | Intimate belated observer / cramped foreground occlusion / close soft-edge depth / bleeding neon mixed tones / hesitant handheld pauses / lingering voiceover | Urban longing, missed connection, memory vignettes | `scorsese-momentum` |
| `scorsese-momentum` | Appetite-driven insider / continuous stabilizer tracking / agile standard-to-wide energy / bold practical club or street glow / propulsive rise then abrupt silence / dense diegetic sound | Ambition arcs, ensemble subcultures, moral descent | `hitchcock-suspense`, `wong-kar-wai-drift`, `villeneuve-monolith`, `hou-hsiao-hsien-static` |
| `kurosawa-epic` | Class-and-terrain observer / telephoto lateral compression / crisp atmospheric depth / storm or harsh natural light / long stillness before brief eruption / wind and rain beds | Period conflict, group standoff, elemental struggle | `hou-hsiao-hsien-static` |
| `villeneuve-monolith` | Humble scale witness / vast empty framing with tiny human anchor / clean atmospheric haze / restrained desaturated bounce / long contemplative holds / sub-bass room resonance | Sci-fi allegory, desert desolation, solemn mystery | `scorsese-momentum` |
| `zhang-yimou-color` | Ceremonial collective view / strict symmetric color fields / crisp architectural framing / saturated single-hue bounce / rhythmic chapter pacing / percussive motion cues | Mythic drama, ritual tension, color-coded chapters | `hou-hsiao-hsien-static` |
| `hou-hsiao-hsien-static` | Distant patient witness / doorway frame-within-frame / deep fixed tableau / available natural room spill / unhurried entries and exits without chasing / off-screen life | Family history, quiet realism, generational observation | `scorsese-momentum`, `kurosawa-epic`, `zhang-yimou-color` |
| `park-chan-wook-formal` | Ironic formalist eye / ornate layered geometry / crisp tilted or impossible axes / sculpted cool-warm contrast / razor-sharp pattern cuts / polite tension under threat | Revenge suspense, dark irony, twist drama | `spielberg-reaction` |

## 2. Sixteen Core Lighting Schemes (+3 Extended Setups)

Pick one lighting scheme per scene before choosing shot tweaks. Write "no fill; shadow side preserved" explicitly when a scheme omits fill light.

| # | Scheme ID | Key Light | Fill Light | Rim / Back | Ratio | Shadow Tint | Typical Use |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `classic-three-point` | 45 deg front-side soft key | Opposite soft bounce | Gentle high hair separation | 2:1 | Neutral cool gray | Interviews, balanced dialogue |
| 2 | `high-contrast-three-point` | 45 deg hard key, tight spill | Black-flagged minimal fill | Strong hard edge rim | 5:1+ | Deep slate black | Drama, thriller confrontation |
| 3 | `rembrandt-portrait` | 45 deg elevated soft key forming cheek triangle | Light card preserving texture | Narrow rear edge accent | 3:1 | Warm umber shadow | Classical portrait, quiet confession |
| 4 | `split-chiaroscuro` | 90 deg hard lateral key | None; dark side unlit | Optional razor edge | 8:1+ | Charcoal or deep blue | Antagonist reveal, inner split |
| 5 | `loop-portrait` | 30-45 deg soft key with gentle drop-off | Low on-axis bounce | Soft hair separation | 2:1 | Clean neutral | Friendly talking head, portrait |
| 6 | `overhead-butterfly-soft` | High centered soft wash | Lower chin bounce | Subtle crown glint | 1.5:1-2:1 | Soft clean gray | Polished editorial portrait |
| 7 | `short-side-modeling` | Soft key on far side away from lens | Very faint near-side bounce | Balanced rear edge | 4:1 | Cool muted shadow | Sculpted entrance, guarded character |
| 8 | `rim-silhouette` | None on front plane | None or trace ambient | Dual hard rear edge lights | 10:1+ | Solid dark silhouette | Hero tease, mystery reveal |
| 9 | `motivated-practical` | Hidden key matched to visible lamp or screen | Natural room wall bounce | Secondary window or doorway cue | 3:1-5:1 | Warm or green room cast | Realistic interiors, domestic drama |
| 10 | `natural-window-soft` | Single broad side window source | Passive pale wall bounce | None required | 2:1-3:1 | Neutral gray-green | Everyday conversation, documentary |
| 11 | `golden-hour-backlight` | Low grazing warm sun near horizon | Cool open-sky ambient fill | Direct sun edge flare | 4:1-5:1 | Cool blue-gray shadow | Farewell, nostalgia, dusk chase |
| 12 | `blue-hour-ambient` | Omni-directional dusk sky scatter | Even low ambient fill | Tiny distant practical dots | 1.5:1-2:1 | Muted indigo steel | Solitude, transition, quiet night |
| 13 | `cold-moonlight` | High rear-angle soft cool source | Trace ground bounce | Shoulder and hair sheen | 5:1-7:1 | Deep navy cyan | Quiet night exterior, eerie calm |
| 14 | `overcast-flat-realism` | Diffuse overhead cloud canopy | Soft ground bounce | None | 1.5:1-2:1 | Low-sat stone gray | Raw documentary, bleak realism |
| 15 | `harsh-noon-direct` | Overhead direct sun | Hard ground bounce | Top hard edge | 6:1+ | Crushed crisp shadow | Survival heat, gritty daylight |
| 16 | `neon-wet-contrast` | Saturated practical signage from side | Wet pavement bounce | Opposing colored edge | 5:1-7:1 | Deep cyan and magenta | Rainy night street, urban noir |
| 17 | `candlelight-firelight` | Low upward warm flame source | Weak nearby surface bounce | None | 7:1+ | Deep warm brown black | Intimate vow, period night |
| 18 | `institutional-fluorescent` | Overhead continuous cool strips | Weak unsoftened wall bounce | Flat top sheen | 4:1-6:1 | Sickly green-cyan | Hospital, corridor, sterile office |
| 19 | `volumetric-dust-shaft` | Single hard beam angled through haze | Deep room darkness | Air particles catch beam | 6:1-8:1 | Dense smoky charcoal | Ruins, attic discovery, suspense |

> Note: Entries 1 to 16 cover the core studio, natural, and night setups; 17 to 19 extend period flame, institutional, and atmospheric beam situations when the scene demands them.

## 3. Five Color-Temperature & Atmosphere Variants

Apply one variant after picking the lighting scheme:

| Variant ID | Visual Feel | Best Pairing |
| --- | --- | --- |
| `warm-tungsten` | Amber practical warmth, classic interior glow | Home, cafe, intimate drama, period room |
| `neutral-daylight` | Balanced clean white highlights and natural skin | Daytime exteriors, interviews, clean realism |
| `cool-clinical` | Pale blue-steel neutrality, restrained emotion | Thriller, sterile corridor, investigative sci-fi |
| `candle-low` | Deep orange-gold low illumination, fast falloff | Candlelit table, fireside, hushed nocturnal vow |
| `mixed-contrast` | Cool window or street ambience paired with warm practical lamp | Naturalistic dusk interiors, rainy night rooms |

## 4. Four-Way Reverse Lookup Tables

Walk strictly from **A -> B -> C -> D**. Never pick a single-shot lighting trick before locking the sequence baseline.

### A. Genre / Format -> Sequence Baseline

| Genre / Format | Camera Texture, Focal Family, DoF | Lighting Scheme + Variant + Ratio | Rationale |
| --- | --- | --- | --- |
| Intimate drama / romance | Clean digital or subtle film grain, standard 35-50mm feel, balanced DoF | `motivated-practical` or `natural-window-soft`, `warm-tungsten` or `mixed-contrast`, 2:1-3:1 | Light feels lived-in, never staged |
| Suspense / noir crime | Tight contrast texture, wide-to-standard, balanced DoF | `high-contrast-three-point` or `split-chiaroscuro`, `cool-clinical` or `mixed-contrast`, 6:1+ | Unlit areas carry narrative tension |
| Horror / unease | Sharp clean or subtle diffusion, wide, deep focus | `institutional-fluorescent` or `volumetric-dust-shaft`, `cool-clinical`, 8:1 | Ambiguity stays visible inside depth |
| Sci-fi / future order | Large crisp frame, wide-to-standard, balanced-to-shallow | `institutional-fluorescent` or `neon-wet-contrast`, `cool-clinical`, 4:1 | Environment emissives motivate light |
| Period / mythic drama | Rich analog texture, wide-to-standard, balanced-to-deep | `candlelight-firelight` or `golden-hour-backlight`, `candle-low` or `warm-tungsten`, 3:1-5:1 | Authentic era sources ground wonder |
| Action / chase | Dynamic wide lateral framing, balanced-to-deep focus | `high-contrast-three-point` or `neon-wet-contrast`, `mixed-contrast`, 4:1 | Deep readability tracks limb trajectories |
| Observational documentary | Subtle grain, eye-level natural focal feel, gentle handheld | `overcast-flat-realism` or `natural-window-soft`, `neutral-daylight`, 1.5:1-2:1 | Natural light protects unpolished truth |
| Vertical short narrative | Crisp digital, tight-to-standard framing, shallow-to-balanced | `motivated-practical` or `natural-window-soft`, `warm-tungsten`, 3:1 | Narrow frames need fast, clean light reads |

### B. Scene Environment -> Camera & Lighting

| Environment | Recommended Camera Setup | Lighting Scheme + Variant | Key Cue |
| --- | --- | --- | --- |
| Compact bedroom / rental | Standard-wide, balanced DoF, slightly low eye height | `motivated-practical` (`warm-tungsten`) | Keep walls one stop darker to add depth |
| Large hall / warehouse | Wide, deep focus, steady glide or slow rise | `volumetric-dust-shaft` or `institutional-fluorescent` | Lit islands turn movement into drama |
| Cafe / dining table | Standard, balanced DoF, locked or slow push-in | `motivated-practical` + `natural-window-soft` (`mixed-contrast`) | Let the table lamp own the face key |
| Office / meeting room | Standard-wide, balanced DoF, locked | `classic-three-point` or `institutional-fluorescent` (`cool-clinical`) | Control harsh ceiling bounce evenly |
| Sterile corridor | Wide, deep focus, steady track | `institutional-fluorescent` (`cool-clinical`) | Unbroken parallel overhead strips; no fill |
| Interrogation / standoff | Standard-to-telephoto, balanced DoF, locked | `split-chiaroscuro` or `high-contrast-three-point` | Overhead or table source shadows eyes |
| Car interior (day) | Telephoto feel, shallow DoF, locked or slight sway | `natural-window-soft` (`neutral-daylight`) | Side window lights one cheek only |
| Car interior (night) | Standard, balanced DoF, locked | `neon-wet-contrast` or `motivated-practical` | Passing lamps sweep moving highlights |
| Rainy night street | Wide-to-standard, balanced DoF, lateral track | `neon-wet-contrast` (`mixed-contrast`) | Wet asphalt acts as a colored bounce plane |
| Open landscape / coast | Wide, deep focus, locked or gentle pull-out | `golden-hour-backlight` or `blue-hour-ambient` | Time of day substitutes for fixtures |
| Foggy forest / ruins | Standard-wide, balanced-to-deep, slow push-in | `volumetric-dust-shaft` (`cool-clinical` or `warm-tungsten`) | Pair backlight with visible airborne haze |
| Performance stage | Standard-wide, balanced DoF, lateral track or arc | `neon-wet-contrast` or `rim-silhouette` | Backstage practicals restore human warmth |

### C. Character Function -> Framing & Lighting

| Narrative Function | Framing Guidance | Lighting Choice | Note |
| --- | --- | --- | --- |
| Everyday protagonist | Eye level, standard lens feel, balanced DoF | `classic-three-point` or `motivated-practical` | Anchor audience neutrality first |
| Conflicted protagonist | Tighter standard or telephoto, shallow DoF, gentle push | `short-side-modeling` or `high-contrast-three-point` | Keep half the face in quiet shadow |
| Antagonist / threat | Low or telephoto compression, locked or slow zoom | `split-chiaroscuro` or `rim-silhouette` | Withhold full facial detail for tension |
| Authority figure | Slight low angle, wide-to-standard, slow rise or pull | `high-contrast-three-point` | Downward shadow adds quiet weight |
| Vulnerable subject | Slight high or soft eye level, telephoto shallow DoF | `rembrandt-portrait` or `natural-window-soft` | Light wraps gently rather than cutting |
| Elder character | Standard-to-telephoto, shallow DoF, calm locked hold | `rembrandt-portrait` or `golden-hour-backlight` | Side texture reads story; describe visible features |
| Child character (safe framing) | Lower lens to child eye height, balanced DoF | `overcast-flat-realism` or `natural-window-soft` | Low gentle contrast; avoid explicit minor ages in prompts |

### D. Plot Beat / Emotion Turn -> Dynamic Lighting Shift

| Plot Beat | Luminance & Contrast Shift | Practical Execution |
| --- | --- | --- |
| Calm setup | Open ratio (2:1-3:1), readable background | Even motivated room light, neutral skin exposure |
| Creeping unease | Drop background one stop, move key toward side | Switch from front bounce to single lateral practical |
| Reveal / reversal | Shift specular or exposure priority onto reveal target | Let turning head or opened door break shadow plane |
| Confrontation peak | Tighten shadow side (5:1-8:1), freeze warm/cool tension | Hold hard key; avoid random pulsing flicker |
| Quiet aftermath | Soften fill, ease ratio back toward open ambient | Retain faint trace of conflict shadow; do not snap bright |

## 5. Five-Step Conflict Adjudication Hierarchy

When two lookup rows disagree, resolve strictly in this order:

1. **Sequence baseline lock** wins over individual scene or shot impulses.
2. **Scene physical reality** (actual windows, lamps, weather, time of day) wins over generic mood labels.
3. **Plot beat turn** wins over static character defaults for the pivotal shot only.
4. **Character function** wins over decorative styling when readability matters.
5. **Single-shot polish** never violates rules 1 through 4.

## 6. Result-Language Translation Contract (Seven Observable Elements)

Never write lighting brand names, fixture wattages, or softbox model names. Every lighting block must specify these 7 observable items concisely:

1. **Primary source**: visible lamp, side window, overcast sky, overhead strip, street sign, or low flame.
2. **Direction**: exact angle relative to subject and frame edge (e.g. high upper-left 45 deg, grazing from rear right).
3. **Camera side**: camera on the shadow side or the illuminated side of the face.
4. **Lit-to-shadow balance**: open modeling (2:1), dramatic cheek shadow (4:1), or silhouette edge only (8:1+).
5. **Background luminance**: background one to two stops darker than subject, matched, or softly backlit.
6. **Exposure priority**: protect natural skin highlights, window exterior detail, or deep shadow readability.
7. **Allowed highlights**: crisp eye catchlights, wet pavement reflections, glass rim glint, or beam haze; exclude unmotivated glare.
