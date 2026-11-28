---
section: Fixed
commits:
  - fix(minigame): share subpackage mounts and propagate host failures
---
**Mini-game subpackage downloads can be retried after a host failure.** Concurrent requests for the same package share a single mount, and a failed host callback lets every waiting request finish with an error so the package can be requested again.
