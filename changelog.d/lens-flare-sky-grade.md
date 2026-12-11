---
section: Fixed
commits:
  - fix(render): preserve sky coverage through lens flare
---
**Lens flare preserves terrain silhouettes through highlight compression and exposure.** Bloom and lens flare now use the same compositing rule to keep sky and surface coverage available to later effects.
