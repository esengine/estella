---
section: Fixed
commits:
  - fix(render): preserve sky coverage through scene LUT grading
---
**Scene LUT grading preserves fogged silhouettes.** The LUT grades the sky and distant surfaces separately at antialiased edges, so subsequent highlight compression does not leave an overly bright outline.
