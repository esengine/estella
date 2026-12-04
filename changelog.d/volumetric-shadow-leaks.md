---
section: Fixed
commits:
  - fix(render): stop sunlight leaking through volumetric shadows
---
**Fog and underwater shafts respect nearby shade in large scenes.** A wide shadow map no longer lets sunlight leak through short distances behind roofs and other occluders in a participating medium.
