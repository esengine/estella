---
section: Fixed
commits:
  - fix(editor): refresh previews after live assets settle
---
**External edits refresh asset previews from the latest asset data.** The file watcher publishes changes after the editor has updated its asset index and live handles, so an immediate redraw can acquire the new version.
