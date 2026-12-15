---
section: Fixed
commits:
  - fix(render): blend directional shadow cascades across changes in texel scale
---
**Thin shadows fade more smoothly between directional shadow cascades.** The renderer now accounts for the resolution difference between neighbouring maps when blending them. The fade at the end of the shadow distance stays the same.
