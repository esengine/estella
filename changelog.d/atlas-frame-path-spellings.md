---
section: Fixed
commits:
  - fix(assets): resolve atlas frames from exact texture references
---
**Packed sprites keep the right crop across path spellings.** References written with backslashes resolve to the correct atlas frame, and standalone textures with a literal `#` in their name keep their own dimensions and UVs.
