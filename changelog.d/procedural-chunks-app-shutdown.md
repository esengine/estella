---
section: Fixed
commits:
  - fix(streaming): release procedural layers when an app quits
---
**Procedural chunks are cleaned up when an app closes.** Closing a preview releases published chunks and drops late answers. Running the app again starts a fresh scheduler and frame budget.
