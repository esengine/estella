---
section: Changed
commits:
  - "feat(rain): wet surfaces darken by porosity and glint with every light"
---
**Wet ground in the rain now looks wet, not just darker.** The Rain effect used to darken everything it wetted by the same amount. Now it follows Lagarde's model of wet materials. A rough, porous surface darkens and its colour deepens. A smooth, sealed one changes a quarter as much, and a metal not at all. A film of water lies over everything the rain reaches, thinner on walls, and every light in the scene glints off it: at night a wet street carries the long reflections of its street lamps, and a low sun glares off the road. The sun's glint respects its shadows, and ground under shelter stays dry as before. New Rain parameters control it: Wet Darkening (default 0.45), Wet Saturation (0.3), Film Roughness (0.2), Puddle Roughness (0.05) and Wet Glint (1; 0 turns the glints off). It works on every material, terrain included, with no change to them. On an RTX 3060 at 4K the glints cost about 0.5 ms with four lights.
