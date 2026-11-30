---
section: Fixed
commits:
  - fix(editor): invalidate HLOD previews when resolved sources change
  - fix(editor): ship HLOD source refresh
---
**HLOD previews track changes to the files their clusters use.** Editing a mesh or world-settings prefab without an extension refreshes the panel, and a path alias that starts resolving to a different mesh marks the affected proxy out of date.
