---
section: Fixed
commits:
  - fix(render): update texture budgets when GPU content is replaced
---
**Texture budgets follow the resident size after streaming and device recovery.** When a texture takes new GPU content behind its existing handle, the resource pool charges the replacement size and uses it for cache eviction.
