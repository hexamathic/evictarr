#!/bin/sh
# linuxserver.io-style user mapping: run as PUID:PGID so files in /config belong to the host user.
set -e

PUID=${PUID:-1000}
PGID=${PGID:-1000}

if [ "$(id -u)" = "0" ]; then
  # The node image ships a "node" user with uid/gid 1000; remap it.
  if [ "$(id -g node)" != "$PGID" ]; then
    groupmod -o -g "$PGID" node
  fi
  if [ "$(id -u node)" != "$PUID" ]; then
    usermod -o -u "$PUID" node
  fi
  # Only walk /config when ownership is off (a recursive chown is slow with many backups).
  if [ "$(stat -c %u:%g /config)" != "$PUID:$PGID" ] || \
    [ -n "$(find /config \( ! -user "$PUID" -o ! -group "$PGID" \) -print -quit)" ]; then
    chown -R node:node /config
  fi
  echo "Running Evictarr as uid=$PUID gid=$PGID"
  exec gosu node "$@"
fi

exec "$@"
