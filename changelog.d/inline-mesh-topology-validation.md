---
section: Fixed
commits:
  - fix(render): validate inline mesh indices before upload
---
**Invalid inline mesh geometry leaves the previous mesh intact.** Fractional, wrapped, and out-of-range indices are rejected before upload so saved geometry stays consistent with the mesh the engine draws.
