---
section: Fixed
commits:
  - "fix(viewport): right-drag looks around from where the eye stands, and the wheel walks on through once it is as close as it zooms - right-drag swung the eye round a focus metres ahead, so a turn inside a room threw it out of the room, and the wheel stopped about fourteen units short of the focus, so a room could not be entered"
  - "fix(viewport): the 3D view looks around from where the eye stands on right-drag, and the wheel walks on through"
---
**Looking around in the 3D view stays where you are.** Right-drag in a perspective view used to swing the eye around a point several metres ahead, so turning inside a room threw you out of it, and the wheel stopped well short of that point, so you could not get into a room at all. Right-drag now turns the eye where it stands, as in other scene editors, with **W A S D Q E** flying while the button is held. Wheeling on once the view is as close as it zooms moves the eye forward. **Alt** + drag still orbits around what you are looking at.
