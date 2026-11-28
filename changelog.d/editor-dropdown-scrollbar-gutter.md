---
section: Fixed
commits:
  - fix(editor): stabilize dropdown rows when scrollbars appear
---
**Dropdown labels and check marks stay aligned while filtering.** Lists reserve room for a scrollbar on systems where scrollbars take up space, so the remaining options keep their width when the scrollbar disappears or returns.
