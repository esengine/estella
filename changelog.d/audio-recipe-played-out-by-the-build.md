---
section: Added
commits:
  - "feat(audio): a build plays out a sound or music recipe whose import settings ask it to"
---
**A sound or a piece of music made from a recipe can be played out by the build.** An `.essound` or `.esmusic` ships as its source and is played out on the device the first time it is loaded: a fraction of a second for a click, and for a theme tens of seconds of a phone's processor, on the main thread where the host gives the engine no worker. With `"bake": "build"` in the recipe's import settings (its `.meta`), the build plays it out and ships the recording in its place, under the same asset, compressed with the other recordings when the build compresses audio; the game loads it as it would any clip and the device makes nothing. A game whose theme took 22 of the 58 seconds its main thread worked before the first frame of play, at a phone's speed, reached that frame in 34 seconds where it had taken 45 to 63. The recordings a recipe plays (a sampled instrument's notes) still ship beside it.
