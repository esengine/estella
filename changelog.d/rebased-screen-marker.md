---
section: Fixed
commits:
  - fix(ui): keep world markers aligned in rebased hierarchies
---
**Screen markers stay aligned with their models far from the world origin.** World anchors preserve the same local camera and target offsets used by the renderer, so labels and other markers follow models inside large-world hierarchies.
