---
section: Fixed
commits:
  - fix(render): keep sky-aware grades ahead of merged-image effects
---
**Post-processing keeps fogged silhouettes clear when adjacent effects are combined.** Sky and terrain highlights are graded separately before effects such as sharpening read the composite, so combining effects no longer adds a bright fringe to the silhouette.
