---
section: Fixed
commits:
  - fix(render): keep water reflection colours on their hit surface
---
**Water reflections no longer pull bright streaks from neighbouring foreground objects.** The colour filter checks depth before mixing neighbouring pixels, so a reflection keeps the colour of the surface its ray hit.
