#!/bin/sh
# Runs Agent Pool in its container (Dockerfile).
#
# The page and the proxy listen on 127.0.0.1 only, which Docker cannot publish. socat passes on what arrives at the
# address of the container, so the app itself opens nothing more than it does elsewhere.
ip=$(hostname -i)
for port in "$UI_PORT" "$TC_PORT"; do
  socat "TCP-LISTEN:$port,bind=$ip,fork,reuseaddr" "TCP:127.0.0.1:$port" &
done

node src/server/server.mjs &
app=$!
trap 'kill -TERM "$app" 2>/dev/null' TERM INT
wait "$app"
code=$?
# A signal ends the first wait before the app has ended.
while kill -0 "$app" 2>/dev/null; do
  wait "$app"
  code=$?
done
# The app ends before its proxy, which may still be saving a renewed sign-in. The container ends everything with this
# script, and a sign-in that was renewed but not saved is lost. Docker limits the wait: stop_grace_period.
while pgrep -f '[i]ndex.js server' >/dev/null; do sleep 0.2; done
exit "$code"
