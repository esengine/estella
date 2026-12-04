---
section: Fixed
commits:
  - fix(render): refresh fog lighting when cloud layers move
---

**Volumetric fog follows cloud layer edits immediately.** Moving or reshaping a shadow-casting cloud layer refreshes the fog's lighting history so the previous light and shadow pattern no longer lingers.
