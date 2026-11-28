---
section: Fixed
commits:
  - fix(assets): refresh registry assets when an in-flight input changes
---
**A source saved during asset loading takes effect on the first publication.** The registry re-reads changed inputs such as an external Tiled tileset and discards the superseded result. During a refresh, the last published asset stays available until the current inputs are ready.
