---
section: Fixed
commits:
  - fix(camera): refresh idle views when display scaling changes
---
**Display scaling changes refresh idle viewports.** When a game switches to integer scaling, on-demand rendering updates the letterboxed picture and its pointer mapping together.
