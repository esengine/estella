---
section: Fixed
commits:
  - fix(assets): validate local bounds when reading and writing mesh files
---
**Mesh tools reject invalid bounds before rendering.** Reading or writing an `.esmesh` with a nonfinite, reversed, or overflowing bounding box reports the affected axis. Editing and export use the same format checks.
