---
section: Fixed
commits:
  - "fix(water): underwater light goes blue with depth, has no grain in open water, and keeps its lengths in a metre project"
---
**Under water the sun's light goes blue with depth and no longer shows a grain, and a metre project sees the same water a centimetre one does.** The light the water scatters toward the camera was dimmed by one extinction for all three colours, so deep water looked brown where it should go blue. It is now the closed-form answer for open water, colour by colour, and the walk along the ray only decides how much of it shadows and the waves' pattern leave; the pattern is kept near the lens and averages out further off, so open water has no per-pixel grain. The effect's lengths (`u_range`, `u_shaftRange`, `u_lightFalloff`) now follow the project's unit: with `unitsPerMeter: 1` the shafts were walked two kilometres in 24 steps.
