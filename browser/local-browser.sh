#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"

legacy=${SMI_BROWSER_SOURCE:-../../smi-browser}
if [[ ! -f "$legacy/tiled_browser.py" || ! -d ../../smi-tiled/src/smi_tiled ]]; then
    echo 'Place the smi-browser and smi-tiled checkouts beside smi-finch-vibes before launching.' >&2
    exit 1
fi

frontend=$(cd "${FINCH_FRONTEND:-../frontend}" && pwd)
(
    cd "$frontend"
    if [[ ! -x node_modules/.bin/esbuild || ! -f node_modules/.package-lock.json || package-lock.json -nt node_modules/.package-lock.json ]]; then
        npm ci --ignore-scripts
    fi
    header=dist/components/FinchAppLayout/FinchHeader.js
    if [[ ! -f "$header" || node_modules/.package-lock.json -nt "$header" || -n $(find src/components/FinchAppLayout -type f -newer "$header" -print -quit) ]]; then
        npm run build
    fi
)
if [[ ${1:-} == --analysis-only ]]; then
    shift
    bash build.sh --analysis-only
    exec pixi run --locked --manifest-path pixi.toml serve-analysis "$@"
fi
bash build.sh
exec pixi run --locked --manifest-path pixi.toml serve "$@"
