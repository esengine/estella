---
section: Fixed
commits:
  - fix(render): align fog and ground cloud shadow coordinates
---

**Cloud shadows land at the correct height in orthographic fog.** Volumetric fog and ground cloud shadows now use the same reference plane, so rays at different heights see the same cloud layer.
