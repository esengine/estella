---
section: Fixed
commits:
  - fix(render): refresh clouds and fog after coverage cuts
---
**Sky and fog update together when cloud cover changes abruptly.** Realtime clouds and cloud shadows in fog discard stale history, and baked clouds render live while the new panorama fills.
