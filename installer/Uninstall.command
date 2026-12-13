#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
"$DIR/versions/{{VERSION}}/node/bin/node" "$DIR/versions/{{VERSION}}/program/installer/uninstall.mjs" --root "$DIR" "$@"
printf "Press Enter to close..."
read -r _
