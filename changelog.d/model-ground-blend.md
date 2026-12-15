---
section: Added
commits:
  - "feat(modeling): a model fades into the ground it stands on when its source asks - material.ground writes the Ground Blend shader, which now keeps the Model shader's grain, so a rock no longer ends in a hard line round its foot"
  - "feat(modeling): tell the model about material.ground - a rock, a wall or a foundation fades into the ground round its foot"
---
**A model can fade into the ground it stands on.** `material: { ground: { blend, noise?, noiseScale? } }` in a model's source bakes its material with the Ground Blend shader: up to `blend` scene units above where it meets the ground, its colour turns to the ground's, so a rock, a wall or a foundation sits in the land instead of on it. A rebake keeps what was set on the material by hand. Ground Blend now keeps the repeating detail a rock is grained by (`u_detailMap`), which it used to drop; to make room, its emission map is gone, and `u_emissive` still glows as a colour. A tree, hair or a painted glow cannot take the fade, and the bake says so.
