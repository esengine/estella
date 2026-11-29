---
section: Fixed
commits:
  - fix(editor): unify changed paths across live asset reloads
---
**Live assets and previews agree on which files changed.** The editor recognizes the same folder and sidecar paths when refreshing viewport assets, skeletal animations, and cached previews. Large batches also spend less time finding the affected assets.
