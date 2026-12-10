---
section: Fixed
commits:
  - fix(render): keep positional lights aligned after rebasing
---
**Point and spot lights retain small parent-relative offsets far from the world origin.** Direct lighting, projected light textures, and mesh shadow maps use the same rebased position, so a light and its shadow footprint follow the authored placement.
