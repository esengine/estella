---
section: Fixed
commits:
  - fix(render): use visible draws for selection geometry
  - fix(editor): hide overlays for disabled mesh renderers
---
**Selection bounds and handles follow the draws that remain visible.** Disabling a mesh lets a visible sprite or shape on the same entity drive the selection and its parallax offset. Disabled meshes also leave the selected and scene-wide wire overlays.
