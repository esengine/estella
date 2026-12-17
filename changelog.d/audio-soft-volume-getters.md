---
section: Fixed
commits:
  - "fix(audio): the master, music, SFX and UI volume getters read back what was set on a platform without a mixer graph - they answered 1 while the volume they set was in effect"
---
**Volume getters agree with the volume set, on every platform.** Where audio has no mixer graph (mini-game hosts, the native shell), `setMasterVolume`, `setMusicVolume`, `setSFXVolume` and `setUIVolume` already changed what played, but `getMasterVolume` and its siblings still answered 1, so a settings screen showed full volume after the player turned it down. They now return the volume that was set, as `getBusVolume` already did.
