---
section: Fixed
commits:
  - fix(streaming): keep retiring entities inactive across hierarchy edits
---
**Entities stay inactive while a streamed scene unloads.** A hierarchy change cannot make a retiring entity visible again, and transfers release only the departing scene's temporary hold on its activity.
