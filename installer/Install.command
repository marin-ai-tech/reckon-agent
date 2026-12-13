#!/bin/sh
DIR=$(CDPATH= cd -- "$(dirname "$0")" && pwd)
cd "$DIR" || exit 1
./node/bin/node program/installer/install.mjs "$@"
printf "Press Enter to close..."
read -r _
