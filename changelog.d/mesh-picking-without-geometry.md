---
section: Fixed
commits:
  - fix(picking): skip mesh placeholders without a visible icon
---
**Empty or unloaded meshes leave visible objects selectable.** Click and marquee picking skip a mesh with no geometry unless the editor draws a selectable icon for its entity.
