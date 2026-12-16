---
section: Added
commits:
  - "feat(quality): a phone's quality level and background shader compilation are set per target, with each target's default shown"
  - "feat(settings): Phone and tablet level and Compile shaders in the background have a column per target"
---
**Project Settings > Quality > By target sets a phone's level and background shader compilation for Web, playable ads, mini-games and native apps separately.** Each column shows its default, which is what each target already did: phones run Medium on Web, playable ads and native apps and keep the full picture in a mini-game; background compilation is on for Web (and editor Play) and off elsewhere. Before, the compilation default per target was described in one row's text and the phone level was not a setting. A mini-game now knows a phone from the same game in a PC or Mac client, so a level set for mini-game phones does not reach desktop players.
