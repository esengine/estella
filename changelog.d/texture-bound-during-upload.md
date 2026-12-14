---
section: Fixed
commits:
  - "fix(render): loading a texture no longer unbinds another one behind the device's back"
---

**A sprite no longer turns invisible after another texture loads.** On WebGL, a texture finishing its load could unbind
one the game was drawing with, which then stayed blank; it showed after a second device recovery.
