---
section: Fixed
commits:
  - fix(terrain): keep road shoulders continuous at smooth spline joins
---
**Applying a road spline keeps the shoulders smooth across a split.** Two aligned spans grade on their own sides of the join, keeping the wider span from pushing into the narrower one. End caps and intersections keep their existing grading.
