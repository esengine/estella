---
section: Fixed
commits:
  - fix(inspector): preserve joint slots when rebinding a skin
---
**Rebinding a skin preserves the joint slots used by its mesh and weight view.** Empty or missing slots stay in place, the skeleton picker counts valid names, and the viewport updates after a rebind or undo.
