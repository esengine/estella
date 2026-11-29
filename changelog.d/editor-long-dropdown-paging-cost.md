---
section: Changed
commits:
  - perf(editor): find visible dropdown rows by position
---
**Paging through long editor dropdowns reads fewer row positions.** For a 240-option list scrolled to the middle, each page key read 22 option bounds after the change, down from 124, and reached the same options in both directions.
