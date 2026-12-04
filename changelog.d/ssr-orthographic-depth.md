---
section: Fixed
commits:
  - fix(render): use camera depth for orthographic reflection hits
---
**Large orthographic views keep screen-space reflection hits in the correct depth order.** The ray march and hit refinement now use signed view depth for orthographic cameras, preventing distant objects from appearing in reflections where the ray passes over them.
