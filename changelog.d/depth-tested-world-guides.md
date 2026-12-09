---
section: Fixed
commits:
  - fix(render): share logarithmic depth with deferred world overlays
---
**Depth-tested world drawing preserves distant scenery.** Custom draw callbacks use the scene's logarithmic depth in wide perspective cameras. Screen-width lines retain the depths of their world endpoints, so markers stay visible in front of geometry and hidden behind it.
