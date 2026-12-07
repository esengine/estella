#!/bin/bash
# The engine's picture of the local-exposure lab scene: <out>/le_<name>.png.
# usage: le-run.sh <name>     env: PROJECT (the scene: le_project.py, or noise_project.py)  BACKEND (webgl2|webgpu)  HEADLESS_GPU=1  EFFECTS (json list)  Q  SUN_INTENSITY  BAKE=1  OUT  WAIT_MS  WAIT_FRAMES
set -e
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -W)"
ROOT="$(cd "$HERE/../.." && pwd -W)"
OUT="${OUT:-$ROOT/output/render-lab/local-exposure}"
mkdir -p "$OUT"
NAME=$1
P="$OUT/proj_$NAME"
rm -rf "$P" "$OUT/web_$NAME" "$OUT/le_$NAME.png"
python "$HERE/${PROJECT:-le_project.py}" "$P" > /dev/null
cd "$ROOT"
node tools/asset-meta.js "$P/assets" > /dev/null 2>&1
if [ "$BAKE" = "1" ]; then
  # Twice: the bake names its picture by file until it has a .meta (see gi-run.sh).
  node pipeline/bin/estella.mjs bake-scene "$P/assets/scenes/lab.esscene" 2>&1 | tail -1
  node tools/asset-meta.js "$P/assets" > /dev/null 2>&1
  node pipeline/bin/estella.mjs bake-scene "$P/assets/scenes/lab.esscene" 2>&1 | tail -1
  node tools/asset-meta.js "$P/assets" > /dev/null 2>&1
fi
node pipeline/bin/estella.mjs export "$P" --out "$OUT/web_$NAME" 2>&1 | grep -E '"ok"|error' | head -2
node "$HERE/shot.mjs" "$OUT" "$OUT/web_$NAME" "$NAME" 2>&1 | grep -E "error|ERROR|warn|context" | head -8 | cut -c1-240 || true
mv "$OUT/lab-$NAME.png" "$OUT/le_$NAME.png"
echo "le_$NAME.png written to $OUT"
