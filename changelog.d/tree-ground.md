---
section: Added
commits:
  - "feat(render): a tree's trunk fades into the ground at its foot when asked - the Tree Ground shader is Tree with Ground Blend's fade, and material.ground on a tree's source writes it, its far cards staying plain"
  - "feat(modeling): tell the model that material.ground fades a tree's foot too"
---
**A tree's trunk can fade into the ground it stands in.** The new `builtin:tree-ground` shader is Tree, wind and all, with Ground Blend's fade at the foot, so a trunk no longer meets the land in a hard line. In a model's source, `material: { ground: { blend } }` on a tree now writes it, and its far cards stay plain Tree in the opaque pass. Like Ground Blend it is drawn after the opaque scene, so only trees that ask for it get it; a rebake keeps what was set on the material by hand.
