---
section: Fixed
commits:
  - fix(asset): keep transferred bindings out of the previous owner's rollback
---
**Scene transfers keep their updated resources during hot reload.** If a write callback transfers an entity to another scene and then fails, the previous scene rolls back only the fields it still owns.
