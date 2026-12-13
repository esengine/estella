---
section: Added
commits:
  - "feat(gameplay): a third-person camera frames its target by the view a game asks for - ThirdPersonCamera views (distance, shoulder, height and field of view by name), view and viewDamping, eased from one to the next, with a view named sprint taken while the target sprints"
---
**A third-person camera has views.** `ThirdPersonCamera.views` lists ways of framing the character a game asks for by name: each may change how far back the eye sits, how far over the shoulder, how high it looks and how much wider or narrower the field of view is. Set `view` to one (aim, build, carry, drive) and the camera eases to it at `viewDamping`; a wall still draws it in, and a field of view the game sets is kept under the view's change. With nothing asked for, a view named `sprint` is taken while the character sprints.
