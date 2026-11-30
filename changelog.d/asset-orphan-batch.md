---
section: Changed
commits:
  - perf(assets): batch metadata creation for new project files
---
**Folders of new assets register faster during a project scan.** The scan creates missing asset metadata concurrently while preserving existing asset identities and indexing the new files in the same pass.
