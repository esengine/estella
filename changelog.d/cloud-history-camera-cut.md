---
section: Fixed
commits:
  - fix(render): refresh world-anchored clouds after camera cuts
---

**World-anchored clouds update immediately after a camera cut.** Realtime cloud history and baked panoramas use the same camera displacement check, so the previous viewpoint's clouds no longer linger in the new view.
