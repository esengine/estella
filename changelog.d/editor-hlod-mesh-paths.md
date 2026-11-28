---
section: Fixed
commits:
  - fix(editor): share viewport and HLOD mesh source reads
---
**HLOD previews can build proxies for mesh filenames containing `#` or `%`.** Reimporting a mesh referenced by a project-root path updates its triangle count and marks the affected proxy as out of date.
