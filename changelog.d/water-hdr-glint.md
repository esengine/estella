---
section: Fixed
commits:
  - fix(water): preserve HDR glint colour on water surfaces
---
**Intense water glints keep their colour through tone mapping.** Both the detail water and the distant ocean apron fit bright linear colour into the HDR target with one scale for all RGB channels.
