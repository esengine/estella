---
section: Fixed
commits:
  - fix(editor): serialize input map autosaves with document handoffs
---
**Rapid input map edits save in order.** Reopening a map, starting Play, or exporting waits for pending changes, and a failed save is reported in the editor.
