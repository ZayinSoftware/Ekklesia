#!/bin/bash
# The transport certificate proves nothing (the code does), so any throwaway one will do.
set -euo pipefail
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -keyout transport.key -out transport.crt -days 30 -subj "/CN=setup"
echo "export const FP=\"$(openssl x509 -in transport.crt -noout -fingerprint -sha256 | cut -d= -f2)\";" > fp.mjs
npx esbuild browser.mjs --bundle --format=esm --minify --outfile=web/app.js
