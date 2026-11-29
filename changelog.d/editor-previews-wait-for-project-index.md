---
section: Fixed
commits:
  - fix(editor): wait for the full asset index after switching projects
---
**Previews and thumbnails wait for the new project's full asset index.** An incremental file update during project opening no longer starts a preview against an incomplete index.
