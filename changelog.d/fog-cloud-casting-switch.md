---
section: Fixed
commits:
  - fix(render): honor the cloud shadow switch in volumetric fog
---
**Volumetric fog follows the sky's cloud shadow switch.** Turning off cloud shadow casting restores unshaded sunlight in the fog on the same frame.
