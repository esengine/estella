---
section: Fixed
commits:
  - fix(streaming): scope remembered entity references to their source scene
---
**Streamed cells restore remembered references to the intended entities.** Local and declared persistent targets still resolve after reload. A reference to another scene no longer binds to a local entity with the same authored ID.
