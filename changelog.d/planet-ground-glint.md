---
section: Fixed
commits:
  - fix(render): filter narrow highlights on planet terrain
---
**Glossy planet terrain keeps its highlights as the camera moves.** Narrow reflections use the same perspective pixel filtering as flat terrain, so they change smoothly as they cross pixel boundaries.
