---
section: Fixed
commits:
  - fix(render): refresh clouds when layer geometry changes
---

**Cloud layer edits take effect on the first frame.** Realtime cloud history and baked panoramas are refreshed when layer height, thickness or shape changes, so the previous cloud field no longer lingers over the sky.
