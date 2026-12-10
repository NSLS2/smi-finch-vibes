#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
finch=$(cd "${FINCH_FRONTEND:-../frontend}" && pwd)
export NODE_PATH="$finch/node_modules"
beamline=true
out=dist
if [[ ${1:-} == --analysis-only ]]; then
    beamline=false
    out=dist-analysis
fi
"$finch/node_modules/.bin/esbuild" workspace.jsx \
    --bundle --format=esm --minify --define:process.env.NODE_ENV='"production"' \
    --alias:finch-header="$finch/dist/components/FinchAppLayout/FinchHeader.js" \
    --define:BEAMLINE_BUILD="$beamline" --outfile="$out/workspace.js"
if [[ $beamline == true ]]; then
    "$finch/node_modules/.bin/esbuild" qserver.jsx \
    --tsconfig="$finch/tsconfig.json" --alias:@="$finch/src" --alias:src="$finch/src" \
    --bundle --format=esm --minify --jsx=automatic --loader:.png=dataurl \
    --define:process.env.NODE_ENV='"production"' --outfile=dist/qserver.js
fi
cp "$finch/dist/finch.css" "$out/"
cp "$finch/LICENSE" "$out/Finch-LICENSE"
cp "$finch/node_modules/lucide-react/LICENSE" "$out/Lucide-LICENSE"
cp "$finch/node_modules/plotly.js/dist/plotly.min.js" "$out/"
cp "$finch/node_modules/plotly.js/LICENSE" "$out/Plotly-LICENSE"
cp "$finch/node_modules/plotly.js/dist/plotly.min.js.LICENSE.txt" "$out/"
