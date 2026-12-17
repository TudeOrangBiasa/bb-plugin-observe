#!/bin/sh
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT/go/ballast-core"
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o ../../bin/ballast-core .
printf '%s\n' "built: $ROOT/bin/ballast-core"
wc -c < "$ROOT/bin/ballast-core"
