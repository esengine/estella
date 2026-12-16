---
section: Added
commits:
  - "feat(modeling): portrait draws real eyes for the Eye shader with eyeballs - the front of a ball behind the lids, mapped with the pupil where the gaze falls"
  - "feat(model): the model tool tells of portrait's eyeballs for the Eye shader"
---
**A portrait's eyes can be real eyes.** With `eyeballs: 1`, `portrait` draws each eye as the front of a ball behind the
lids, tagged `eyeball`, white, and mapped as a picture of the eye seen from in front with the pupil where the gaze falls,
for a `builtin:eye` material: the wet cornea, the iris behind it, the pupil, the dark limbal ring, the lids' shade and a
catchlight from every light come from the shader instead of being painted on. The ball stays under the lids and over the
skin they close on. `0`, the default, keeps the painted eyes.
