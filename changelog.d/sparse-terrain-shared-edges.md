---
section: Fixed
commits:
  - fix(terrain): load shared edges when sparse tiles first render
---
**Sparse terrain retains its authored edges on the first render.** A new page now loads neighboring tiles that share its boundary samples, so cold caches no longer substitute overview heights and paint along those edges.
