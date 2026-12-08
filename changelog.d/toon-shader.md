---
section: Added
commits:
  - "feat(render): a Toon shader lights a drawn character in bands - a lit tone, a shade of its own colour and a narrow edge between, told by a place's light over its far side's"
  - "fix(render): the character toon shader is builtin:toon-character, so it no longer replaces the stepped Toon"
---
**A Toon Character shader for characters that are drawn, not photographed.** `builtin:toon-character`, with the other character shaders, lights a surface in two bands: a flat lit tone and a shade that is a colour of its own (a warm pink on skin, not the lit colour made darker), with a narrow edge between, a rim of light and an optional highlight with a hard edge. Where the edge falls is told by the light on a place against the light on its far side, so it stays put whatever the lamps' strengths and however bright the sky, and shadows cast on the surface fall in the shade. A shade map holds chosen places in the shade, to draw the shadow under a nose or a jaw.
