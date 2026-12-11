---
section: Fixed
commits:
  - fix(render): preserve shader variants in standalone material exports
---
**Standalone material instances retain their shader variant when reloaded.** Exporting an instance captures the active shader features it inherits, including those of a parent instance that compiled its own variant.
