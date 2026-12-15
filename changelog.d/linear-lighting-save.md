---
section: Fixed
commits:
  - fix(editor): save linear lighting and its output curve before offering reload
  - fix(editor): update linear lighting save and verify packaged output curves
---
**Use Linear Lighting now saves the colour space and output curve together before offering a reload.** The editor keeps an existing ACES or Neutral curve and selects Neutral if none was set. A failed save no longer prompts you to reload, and a reload action from a previous project cannot reload the current one.
