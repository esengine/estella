---
section: Fixed
commits:
  - fix(terrain): keep short planet sea waves continuous
---
**Short waves on large planets keep their detail.** Wave highlights and shoreline foam use render-relative coordinates so they stay continuous where world-scale shader coordinates would round them into blocks.
