---
section: Fixed
commits:
  - fix(prefab): cancel instantiation while nested resources load
---
**Prefab instantiation stops waiting on nested assets when cancelled.** Closing a loading UI page or resetting its world cancels the open promptly, and any asset that finishes loading later is released.
