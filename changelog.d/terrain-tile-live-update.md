---
section: Fixed
commits:
  - fix(terrain): refresh resident tiles when their images change
---
**Loaded terrain tiles pick up saved height and paint image changes.** A tile keeps its last usable data while the replacement loads. An asset reload cannot overwrite an in-progress terrain edit.
