---
section: Fixed
commits:
  - fix(terrain): finish visible surface bakes during shader warm-up
---
**Prewarmed scenes open with their terrain materials ready.** The loading screen waits for the visible baked surface pages, so their textures settle before the first visible frame.
