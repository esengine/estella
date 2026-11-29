---
section: Fixed
commits:
  - fix(inspector): restore focus when a dropdown trigger closes its list
---
**Closing an inspector dropdown from its own trigger puts focus back on that field.** This applies to enum, entity-reference and flags fields, including touch activation.
