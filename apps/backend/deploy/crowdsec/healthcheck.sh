#!/bin/sh
# CrowdSec's health check: healthy once its local API accepts the bouncer
# key Traefik uses (CROWDSEC_BOUNCER_KEY, here BOUNCER_KEY_traefik).
# A check for a bouncer named "traefik" alone isn't enough: that registration
# stays in the crowdsec-config volume after the key changes, and Traefik's
# requests with the new key are then refused (see the docs on changing it).
key="${BOUNCER_KEY_traefik:-}"
[ -n "$key" ] || exit 1
exec wget -q -O /dev/null -T 5 --header "X-Api-Key: $key" \
  'http://127.0.0.1:8080/v1/decisions?ip=127.0.0.1'
