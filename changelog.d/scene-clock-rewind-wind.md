---
section: Fixed
commits:
  - fix(render): rewind cloud drift before an edited weather run
---
**Clouds move to the requested time when rewinding before a weather edit.** Both layers use the authored sky wind up to the requested time, so a later weather edit no longer holds the clouds at its start position.
