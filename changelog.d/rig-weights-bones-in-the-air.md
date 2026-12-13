---
section: Fixed
commits:
  - "fix(modeling): a bone that runs through the air beside a piece no longer weights it, and a piece no bone is inside of takes the weights of the skin it lies on - a root standing between the feet held the inside of each leg and boot still, so a walk pulled sheets of skin between the feet"
---
**Legs and boots no longer tear when a modelled character walks.** A rig with its root on the ground between the feet, as the foot-plant guide asks, ran the root's bone up to the hips through the gap between the legs. That bone was nearer the inside of each leg and boot than the leg's own bones, so the skin there took it and stayed where it stood while the leg swung, and every step drew a sheet of skin from the feet back to the middle.

Weights are now found only from bones a piece is round: a bone sample counts for a piece when most rays out from it meet that piece, which a shin inside a boot open at both ends does and a root beside the boot does not. A piece no bone is inside of, such as a sole, a buckle or an eye, takes the weights of the nearest skin a bone is inside of, so it moves with what it lies on instead of taking a share of the other foot. Bake a rigged model again to get the new weights.
