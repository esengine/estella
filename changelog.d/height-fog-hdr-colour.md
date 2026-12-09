---
section: Fixed
commits:
  - fix(render): preserve bright height fog colour through HDR compositing
---
**Bright height fog keeps its colour through exposure and tone mapping.** The fog composite scales its colour channels together when the result exceeds the range of the HDR render target.
