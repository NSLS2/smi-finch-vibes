#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
finch=$(cd "${FINCH_FRONTEND:-../frontend}" && pwd)
NODE_PATH="$finch/node_modules" "$finch/node_modules/.bin/esbuild" workspace.jsx \
    --bundle --format=esm --minify --define:process.env.NODE_ENV='"production"' \
    --alias:finch-header="$finch/dist/components/FinchAppLayout/FinchHeader.js" \
    --outfile=dist/workspace.js
NODE_PATH="$finch/node_modules" "$finch/node_modules/.bin/esbuild" qserver.jsx \
    --tsconfig="$finch/tsconfig.json" --alias:@="$finch/src" --alias:src="$finch/src" \
    --bundle --format=esm --minify --jsx=automatic --loader:.png=dataurl \
    --define:process.env.NODE_ENV='"production"' --outfile=dist/qserver.js
cp "$finch/dist/finch.css" dist/
cp "$finch/LICENSE" dist/Finch-LICENSE
cp "$finch/node_modules/lucide-react/LICENSE" dist/Lucide-LICENSE
cp "$finch/node_modules/plotly.js/dist/plotly.min.js" dist/
cp "$finch/node_modules/plotly.js/LICENSE" dist/Plotly-LICENSE
cp "$finch/node_modules/plotly.js/dist/plotly.min.js.LICENSE.txt" dist/
