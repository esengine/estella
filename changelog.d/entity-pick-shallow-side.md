---
section: Fixed
commits:
  - fix(picking): preserve shallow side crossings in transformed bounds
---
**Shallow rays can pick objects through the side of their bounds.** Editor selection and runtime mesh picking check whether rounding could account for the direction on each axis, preserving tiny direction components that carry the ray through a side over a long distance.
