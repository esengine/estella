---
section: Fixed
commits:
  - fix(scene): rebuild editor child lists after attachment
---
**Hierarchy edits save the same children that the editor shows.** Creating, pasting or reparenting entities rebuilds the affected child lists in scene order, even when an older document has stale lists. Pasting a group of siblings updates their shared parent once.
