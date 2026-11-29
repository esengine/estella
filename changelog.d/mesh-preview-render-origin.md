---
section: Fixed
commits:
  - fix(render): give asset previews their own render origin
---
**3D assets stay framed when their vertices are far from the origin.** Mesh and material previews use their own origin, so an offset in the asset or a far-away viewport camera no longer shifts or blanks the preview.
