---
section: Fixed
commits:
  - fix(input): keep cancelled holds out of action release events
---
**Input actions clear cancelled holds without firing release events.** Render updates and fixed simulation steps both discard the old hold and can still receive a real tap made after the cancellation.
