---
section: Changed
commits:
  - perf(planet): reuse resident page cuts as the camera moves
---
**Planet terrain reuses resident patches during camera movement.** When the view selects the same terrain patches, the renderer keeps their stitched layout and updates the detail range for the new view.
