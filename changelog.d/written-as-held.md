---
section: Fixed
commits:
  - "fix(components): a spot light's inner cone is declared at most its outer one, which the editor holds it to"
  - "fix(inspector): a field written as the component holds it is stored as given, and a spot light's inner cone stays within its outer one"
---
**set_field stores a colour or a rotation exactly as given, and a spot light's inner cone stays within its outer one.** A colour given as `{ r, g, b, a }` is stored as those channels (unrounded, past 1 for an emissive colour, and in the component's own space) and a rotation given as a quaternion as that quaternion; a `#rrggbb` hex and degrees still read as the colour picker and the rotation row do. Changing a mesh's colour during Play converts it the same way whether or not the entity is selected. A spot light's Inner Angle is held at or below its Outer Angle, and lowering the outer angle lowers the inner one with it, matching what is drawn.
