---
section: Added
commits:
  - "feat(render): plants thin out close to the eye - u_nearFade on the Foliage shader and Model draws fewer and fewer of a surface's pixels as the camera comes near, and the scene's depth prepass leaves out the same ones, so a bush beside a third-person camera stops hiding the character and leaves no hole"
---
**Plants near the camera fade out.** The Foliage shader and Model (and tree materials derived from it) have a new parameter, `u_nearFade`: the distance from the camera at which a surface is drawn whole. Nearer than that, it draws fewer and fewer of its pixels in a fixed pattern over the screen, and none at 0.4 of the distance, so a bush or a trunk right beside a third-person camera no longer fills the view.

The scene's depth prepass leaves out exactly the pixels the surface leaves out, so nothing behind it is cut away, and its shadow stays. It is 0 by default, which draws everything whole as before; for a camera about 4 m behind the character, about 3 m works.
