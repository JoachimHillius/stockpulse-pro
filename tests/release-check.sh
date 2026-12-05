#!/bin/sh
# Run before every merge. One line: "Release check: PASSED" or "Release check: FAILED — …".
cd "$(dirname "$0")" || exit 1
if [ ! -d node_modules/playwright ]; then
  echo "Release check: FAILED — test tools not installed (run: cd tests && npm run setup)"
  exit 1
fi
exec node run.mjs "$@"
