---
section: Fixed
commits:
  - fix(material): keep texture receipts until their binding changes
---
**A texture stays alive until its material binding is replaced.** Repeated texture writes no longer scan every texture owned by the material. A replacement releases the old texture after the new binding has reached the material and its inheriting instances.
