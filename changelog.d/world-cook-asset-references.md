---
section: Fixed
commits:
  - fix(pipeline): resolve streamed world assets through the project index
---
**Streamed-world builds include meshes with uppercase extensions and resolve legacy asset URL suffixes.** Far proxies include the same indexed meshes that the editor preview reads, and world partitioning expands prefabs referenced with a legacy query or fragment. Literal `#` and `%` in indexed filenames remain supported.
