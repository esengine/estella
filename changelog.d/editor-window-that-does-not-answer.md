---
section: Fixed
commits:
  - fix(editor): a window that does not answer no longer keeps the editor from quitting
---
**A window that has stopped answering no longer keeps the editor open.** Quitting asked the window whether anything was
unsaved and waited for good. Now, after 10 seconds without an answer, it offers to close anyway or to go on waiting, and a
window that crashed with nothing unsaved closes at once.
