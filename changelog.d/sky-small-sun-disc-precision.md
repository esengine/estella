---
section: Fixed
commits:
  - fix(render): preserve small sky sun discs across GPU backends
---
**Small sun discs remain visible across GPU backends.** The sky shader measures the difference between the view and sun directions directly, keeping the edge of the disc stable at small angular sizes.
