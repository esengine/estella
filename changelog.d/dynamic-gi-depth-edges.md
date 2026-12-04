---
section: Fixed
commits:
  - fix(render): keep half-resolution dynamic lighting on the correct surface
---
**Thin foreground objects keep their own indirect lighting in half-resolution Dynamic GI.** The composite rejects light gathered at incompatible depths and evaluates the object's probes directly when the reduced grid misses it.
