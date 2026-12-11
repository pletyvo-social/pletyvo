#!/bin/sh
# CrowdSec's health check: healthy once its local API accepts the bouncer
# key Caddy uses (CROWDSEC_BOUNCER_KEY, here BOUNCER_KEY_caddy).
# A check for a bouncer named "caddy" alone isn't enough: that registration
# stays in the crowdsec-config volume after the key changes, and Caddy's
# requests with the new key are then refused (see the docs on changing it).
#
# The request is a HEAD, sent with nc because BusyBox wget can't: a GET with
# Caddy's key would move that bouncer's last-pull time, and Caddy could then
# miss the end of a ban and keep refusing that address.
key="${BOUNCER_KEY_caddy:-}"
[ -n "$key" ] || exit 1
# The sleep keeps nc from closing its side before the answer: CrowdSec
# drops a request whose client has gone.
status=$({ printf 'HEAD /v1/decisions?ip=127.0.0.1 HTTP/1.0\r\nHost: 127.0.0.1\r\nX-Api-Key: %s\r\n\r\n' "$key"; sleep 3; } |
  timeout 5 nc 127.0.0.1 8080 | head -n 1)
case "$status" in
  "HTTP/1."?" 200 "*) exit 0 ;;
esac
exit 1
