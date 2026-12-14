---
section: Fixed
commits:
  - fix(gameplay): track camera drags by live touch instead of recycled id
---
**Moving with the left thumb no longer unexpectedly turns a first-person camera after a right-side drag.** A new contact can start looking immediately, even when the device reuses a finger id before the next frame.
