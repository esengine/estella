---
section: Fixed
commits:
  - fix(terrain): keep page requests moving after view changes
---
**Terrain can stream into the new view while old requests are still pending.** After a camera move or terrain edit, the current pages can proceed with a bounded reserve instead of waiting for unrelated work to finish.
