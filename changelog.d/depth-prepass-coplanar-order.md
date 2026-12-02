---
section: Fixed
commits:
  - fix(render): preserve coplanar draw order through the depth prepass
---
**Opaque surfaces at the same depth keep their draw order when the depth prepass is on.** The color pass uses the same strict depth test as a frame drawn without a prepass.
