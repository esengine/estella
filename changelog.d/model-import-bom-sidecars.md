---
section: Fixed
commits:
  - fix(import): honor UTF-8 BOMs in asset sidecars
---
**Model imports honor settings in UTF-8 sidecars with a byte-order mark.** Reimporting also keeps product UUIDs and their links to the source model when the sidecars use that encoding.
