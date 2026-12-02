---
section: Changed
commits:
  - perf(render): clip cloud shadows to their atlas tile
---
**Cloud shadows use less GPU time in scenes with other shadows.** The cloud pass clips its draw to the part of the shadow atlas that holds cloud shadows. It preserves the sky shader's atlas coordinates and the cloud shadows it casts on the scene.
