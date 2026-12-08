---
section: Fixed
commits:
  - fix(terrain): keep queued atlas writes with their pages
---
**Terrain pages keep their atlas slots until their writes finish.** When terrain switches from GPU to CPU page generation, the renderer cancels the old GPU work before reusing its slots, preventing stale heights or paint from overwriting the new pages.
