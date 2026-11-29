---
section: Fixed
commits:
  - fix(world): let Play retry far proxy mesh reads after transport failures
---
**Play retries lazy far proxies whose mesh reads temporarily fail.** A transport failure clears the failed generation and mesh read from their caches. Meshes reported missing or unreadable are skipped.
