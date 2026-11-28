---
section: Fixed
commits:
  - fix(timeline): resolve audio and spawn refs from their timelines
---
**Timeline audio and spawn tracks can reference files beside their own timeline.** Editor playback and runtime loading resolve those references from the document that declares them, including when a different timeline loads that document as a child.
