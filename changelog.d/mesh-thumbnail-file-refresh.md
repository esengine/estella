---
section: Changed
commits:
  - perf(editor): keep mesh thumbnails across unrelated file changes
---
**Changing one mesh refreshes its own thumbnail.** The Content Browser and asset picker keep the pictures for unaffected meshes instead of redrawing the whole visible set.
