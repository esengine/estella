---
section: Fixed
commits:
  - fix(world): finish proxy handoffs when scene loads settle
---
**Near cells and far proxies complete their handoff as soon as a load settles.** A ready near cell retires its proxy. A departing near cell can unload when its proxy arrives or fails, based on the latest source demand.
