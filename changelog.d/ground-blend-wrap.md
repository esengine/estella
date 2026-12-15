---
section: Fixed
commits:
  - fix(render): preserve Ground Blend wrap axes across origin shifts
---
**Ground Blend keeps its second texture aligned when the render origin moves around a planet.** A surface projecting world Y onto the vertical texture axis now respects that axis’s repeat, mirror or clamp setting independently of the horizontal axis.
