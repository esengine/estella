---
section: Fixed
commits:
  - fix(editor): keep the thumbnail column when paging in asset pickers
---
**Asset picker paging keeps keyboard focus in the same thumbnail column.** Page Up and Page Down move vertically through the grid and focus the closest thumbnail when the destination row has fewer columns.
