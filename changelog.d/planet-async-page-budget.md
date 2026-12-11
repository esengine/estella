---
section: Changed
commits:
  - perf(terrain): budget asynchronous planet page encoding
---
**Planet terrain spreads page encoding across frames when an asynchronous provider delivers several pages together.** The page budget now covers the encoding work after those replies arrive.
