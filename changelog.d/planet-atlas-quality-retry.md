---
section: Fixed
commits:
  - fix(terrain): retry planet atlas resizing after device recovery
---
**Planet terrain can adopt the selected quality after graphics recovery.** A refused atlas resize keeps the current ground visible and is retried on the rebuilt device without changing the quality setting again.
