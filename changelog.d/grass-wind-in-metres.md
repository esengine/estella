---
section: Fixed
commits:
  - "fix(render): the wind moves grass as far in metres whatever a world unit is - a Foliage material's strength, flutter and the most a wake or a contact moves a plant are lengths, and so is what culling allows for"
  - "fix(editor): a land's mesh plants are written with their sway in the project's own units"
---
**The wind moves grass as far in metres at any world scale.** A Foliage material's `u_windStrength` and `u_flutter` are how far a tip is moved, in world units, and were plain numbers: the two centimetres a blade leans in a project of 100 units to the metre was two metres in one of a unit to the metre, where a meadow was thrown about. They are lengths now, as `u_wakeMax` is: left unset they follow the project's units per metre, and a material that sets them keeps the values it has. The most a contact parts a plant by was 24 units written into the shader and is the param `u_contactMax`, a length too. What culling grows a cell's box by was 30 units at every scale, thirty metres round every cell of a project in metres; it is the material's `u_vertexReach`, thirty centimetres at any scale. A project of 100 units to the metre draws as it did. The Foliage material a land writes for its mesh plants sets its strength and flutter in the project's own units.
