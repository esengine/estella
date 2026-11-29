---
section: Fixed
commits:
  - fix(asset): wait for dependency updates before rebinding live resources
---
**Live fields wait for updated asset dependencies.** A game keeps drawing its current resources while their replacements are prepared, and a late update from a released asset realm cannot invalidate the resources loaded afterward.
