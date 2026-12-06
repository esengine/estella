---
section: Changed
commits:
  - feat(render): occlude reflections by how much of their lobe the occlusion covers
---
**Reflections in occluded places keep what a smooth surface still sees.** The environment's reflection, and a clearcoat's, were multiplied by the occlusion as diffuse light is. They now take Lagarde's specular occlusion: a rough surface loses about what the occlusion says, a smooth one looking along itself keeps more of its narrow reflection. Open surfaces, where the occlusion is 1, reflect exactly as before.
