---
section: Fixed
commits:
  - fix(render): preserve precise scene depth with auto exposure
---
**Distant geometry stays visible with auto exposure enabled.** Cameras with a wide clipping range can keep their high-precision depth path while metering and applying exposure.
