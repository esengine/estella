---
section: Fixed
commits:
  - fix(input): validate input map assets before loading
  - fix(editor): protect unreadable input maps and edit virtual bindings
---
**The input map editor protects files it cannot load.** The editor and runtime validate the same input map format. Invalid or unreadable files stay untouched, legacy maps without a version still load, and virtual input bindings can be edited in the inspector.
