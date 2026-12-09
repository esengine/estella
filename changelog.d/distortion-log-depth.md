---
section: Fixed
commits:
  - fix(render): share logarithmic depth with distortion
---
**Distortion respects logarithmic camera depth.** In the experimental depth mode a depth-tested lens or trail using the built-in Distortion material now uses the same depth encoding as the opaque scene, so front effects remain visible and occluded effects stay hidden.
