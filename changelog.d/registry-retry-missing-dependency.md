---
section: Fixed
commits:
  - fix(assets): retry registry refreshes when missing dependencies arrive
---
**A restored dependency can finish a live asset refresh.** A failed refresh keeps the last working asset and watches the files needed to retry. Adding a missing child timeline can update its playing parent without reopening the scene.
