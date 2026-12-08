---
section: Fixed
commits:
  - fix(render): keep thin foliage widening out of shadow passes
---
**Thin grass casts shadows at its geometry width.** The camera can still widen a subpixel blade to keep it visible, while the shadow pass uses the blade's actual width.
