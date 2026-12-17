---
section: Added
commits:
  - "feat(splat): a GaussianSplat given a skinned body moves as that body does - each splat takes the joints and weights of the skin nearest it"
---
**A Gaussian splat capture of a person can move with a rigged body.** Lay a skinned mesh of the same person over the
capture in its rest pose and name it as the GaussianSplat's **Body**: each splat takes the joints and weights of the body's
vertices nearest it, and is then posed by the engine's skinning as the body is, turning and stretching with the skin
around it, so the capture plays the body's animations. Hide the body's own MeshRenderer to see only the splats. The cloud
is bound again when it is moved against the body. Splats are still ordered from far to near as the body moves, by the
joint each follows most. A body whose skin is split into chunks (more joints than one draw carries) is not followed yet.
