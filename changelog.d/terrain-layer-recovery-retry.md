---
section: Fixed
commits:
  - "fix(terrain): refresh layer pixels on recovery retries"
---
**Terrain layer textures recover from interrupted GPU restoration.** Retrying uses freshly packed layer data and skips surfaces that were removed during recovery.
