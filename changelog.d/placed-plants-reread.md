---
section: Fixed
commits:
  - fix(foliage): placed plants read their files again when one is written on disk - a tree model made again or its picture repainted left every placed tree with the old shape and bark until the project was opened again
---
**Placed plants follow their files when they change on disk.** A field of placed plants (trees grown by a land, or placed by hand) kept the meshes, materials and textures it first loaded, so a tree's model written again or its picture repainted showed only after the project was opened again. It now reads a plant's parts again as soon as one of their files changes, and leaves the rest alone.
