---
section: Added
commits:
  - "feat(modeling): a ponytail, a ribbon or a tail swings along a line of its own - rig.tails puts a spring chain at each point of a path and binds the part's faces to the line it follows"
  - "feat(editor): the drape topic teaches rig.tails - a ponytail, a ribbon or a tail swings along a path of joints, bound to the line it follows"
---
**A ponytail, a ribbon or a tail swings along a line of its own.** `rig.tails` takes a part's faces, the joint it hangs from and a path from where it is held to its tip: a joint goes at each point, the chain swings as a spring bone, and every vertex within `radius` of the line is shared between the two joints either side of the nearest place on it, so the part bends smoothly and stays put where it meets the body. `rig.drape` makes a ring of chains for a skirt or a cape; a tail is for a part that runs out along a curve of its own. It stays out of the `rig.colliders` it names.
