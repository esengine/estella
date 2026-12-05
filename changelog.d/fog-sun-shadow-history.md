---
section: Fixed
commits:
  - fix(render): refresh volumetric fog when sun shadows change
---
**Volumetric fog responds on the first frame when sun shadows are enabled or disabled.** The fog discards lighting from the previous shadow mode, including when cloud shadows stay active.
