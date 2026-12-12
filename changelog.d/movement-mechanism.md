---
section: Added
commits:
  - feat(gameplay): one movement mechanism under every character controller - an intent (what it wants), an environment (floor, gravity, water) and a mode (ground, air, swim) stepped by one function; the first- and third-person controllers only turn their input into an intent, so jump forgiveness and swimming are written once and a third-person character swims too
---
**One movement mechanism under every character controller.** How a character moves is now worked out in one place, apart from who moves it. A controller says only what the character wants: where to go, how fast, jump, rise or dive. The mechanism reads where it is: on the floor or not, gravity, water at its chest. It picks a mode (on the ground, in the air, swimming) and the velocity to ask of the Character Controller 3D. `stepMovement` is public, so an AI, a replay or a game's own controller moves a character exactly as the players' controllers do.

The first- and third-person controllers now run on it and walk, jump and fall as before. Jump forgiveness (a jump just after walking off an edge, or pressed just before landing) is one piece of code instead of two. The **Third Person Controller** gains *Swim Speed* and *Swim Chest*. Off by default; set a Swim Speed and a third-person character swims as a first-person one does.
