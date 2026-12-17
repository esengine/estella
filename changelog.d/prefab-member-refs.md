---
section: Fixed
commits:
  - "fix(scene): a field can name a member inside a prefab instance, by the instance and the member's prefab id"
  - "fix(editor): a field naming a member of a prefab instance is saved as the instance and its member, and finds the member when the scene opens again - it was saved as the member's id, which the loader keeps clear of, so the reference named nothing after a reload"
---
**A reference to an entity inside a prefab instance survives saving the scene.** A field such as a joint's connected body that pointed at a member of a prefab instance named nothing once the scene was opened again, in the editor and in a build. The scene file now records such a field as the instance plus the member (`prefabMemberRefs` on the row, the way `parentPrefabMember` records a parent), and loading points it back at that member. A member the prefab no longer has leaves the field empty, with a warning. Scenes saved before this keep the broken reference until it is set again.
