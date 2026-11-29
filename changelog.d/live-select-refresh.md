---
section: Fixed
commits:
  - fix(editor): preserve dropdown focus and scroll during live updates
---
**Long dropdowns keep focus and scroll position when project choices update.** A short list that grows switches to visible pages in place, while keyboard focus and the visible row follow their option values through the refresh.
