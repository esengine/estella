---
section: Fixed
commits:
  - "fix(editor): a folder named beside the files changed in it does not reload everything it holds - Windows names the folder of every write, so a write into assets/land reloaded each mesh, texture and material under it (and under assets/ when that was named), and a plant read its mesh between the old handle being let go and the new one reaching it"
---
**Writing a file no longer reloads every asset in its folder.** Windows reports the folder of each file written as changed
too, and the editor reloaded everything in a changed folder: a terrain bake writing into `assets/land` reloaded each mesh,
texture and material there, and when `assets/` itself was named, the whole project's. While that ran, what read a mesh in
between (a Foliage's plant) found its handle let go. A folder is now reloaded whole only when nothing inside it is named with
it, as when it is moved or renamed.
