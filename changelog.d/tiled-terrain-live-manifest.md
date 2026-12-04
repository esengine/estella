---
section: Fixed
commits:
  - fix(terrain): refresh live tiled terrain when its manifest changes
---
**Loaded tiled terrain follows changes to its manifest.** The current ground stays visible while the new overview and resident detail load. Invalid replacements and changes that conflict with unsaved terrain edits leave the current ground in place.
