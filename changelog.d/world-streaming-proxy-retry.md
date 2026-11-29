---
section: Fixed
commits:
  - fix(world): retry a failed far proxy once while it stays in range
---
**A temporarily unavailable far proxy can recover while the source stays in range.** The streamer retries once after a one-second delay. A failed proxy still lets the near cell unload, and leaving range resets that proxy's retry allowance.
