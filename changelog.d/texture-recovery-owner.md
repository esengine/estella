---
section: Fixed
commits:
  - "fix(assets): keep texture recovery with its original owner"
---
**Texture recovery respects scene and renderer lifetimes.** Replacing the renderer or releasing a scene during recovery no longer lets queued texture uploads write into the replacement's resources.
