---
section: Fixed
commits:
  - "fix(land): a land's stands keep out of what already stands - applied to a scene, a stand was put wherever its ground let it, so a mushroom stood half inside a rock set by hand and a bulb inside a boulder the land itself had stood there"
---
**A land's stands no longer stand inside other things.** Applying a land (`terrain_apply`) leaves out a stand wherever a
solid of the scene already stands (a rock or an arch placed by hand) or where a stand listed before it took the ground, and
says how many it left out and where, so a mushroom no longer grows half inside a rock.
