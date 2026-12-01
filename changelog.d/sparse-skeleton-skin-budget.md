---
section: Fixed
commits:
  - fix(skinning): keep the bone table for a single fitted section
---
**Skinned meshes with a large skeleton honor the bone limit even when all their triangles fit in one section.** Imports and exports keep a local bone table for the joints the section uses, preserving their skin weights.
