---
section: Fixed
commits:
  - "fix(render): a gust over plants is as long in metres whatever a world unit is - the gust scale of Foliage and of Tree is a rate per length, three metres over grass and thirty through a wood"
  - "fix(editor): a land's mesh plants are written with a gust thirty metres long in the project's own units"
---
**A gust of wind over plants is the same length in metres at any world scale.** The `u_gustScale` of a Foliage material was a plain number per world unit, so the ripple that is three metres long in a project of 100 units to the metre was over three hundred metres long in one of a unit to the metre, and a whole meadow leaned as one. It is now a rate per length: left unset it follows the project's units per metre, and a material that sets it keeps the value it has. The Tree shader's gust is the same kind of number and ten times as long, thirty metres, so a gust is seen to cross a wood where grass shows a ripple. The Foliage material a land writes for its mesh plants sets a thirty-metre gust in the project's own units, where it wrote the number for 100 units to the metre into every project.
