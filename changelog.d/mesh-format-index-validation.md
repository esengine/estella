---
section: Fixed
commits:
  - fix(assets): validate triangle indices in mesh files
---
**Mesh files are checked for invalid triangle indices on read and write.** The editor, export tools, and runtime report incomplete triangle lists and out-of-range indices in base and coarse geometry before those indices can reach rendering or baking.
