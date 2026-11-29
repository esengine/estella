---
section: Fixed
commits:
  - fix(streaming): keep arriving entities inactive until publication
---
**Streamed cells stay inactive until they finish loading.** Descendants stay out of active queries before they attach to their parents, and publication preserves the scene's authored disabled state.
