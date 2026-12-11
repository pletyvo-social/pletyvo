#!/bin/sh
# Traefik doesn't rotate its access log, so this empties it once it passes
# MAX_MB (100 by default). CrowdSec has read the lines by then. Traefik
# appends, so it goes on writing from the start of the emptied file.
f=/var/log/traefik/access.log
max_bytes=$(( ${MAX_MB:-100} * 1048576 ))
while :; do
  if [ -f "$f" ] && [ "$(stat -c %s "$f")" -gt "$max_bytes" ]; then
    : > "$f"
  fi
  sleep 600
done
