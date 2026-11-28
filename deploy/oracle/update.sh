#!/bin/bash
# Safe auto-update: only deploys a new GitHub version if its tests pass, and rolls back if it does not start.
set -uo pipefail
APP=/opt/tawseela/app
LOG=/var/log/tawseela-update.log
cd "$APP" || exit 0
git fetch -q origin main || exit 0
CUR=$(git rev-parse HEAD); NEW=$(git rev-parse origin/main)
[ "$CUR" = "$NEW" ] && exit 0
echo "$(date -u) update $CUR -> $NEW" >> "$LOG"
CHECK=$(mktemp -d)
git worktree add -f "$CHECK" "$NEW" >> "$LOG" 2>&1 || { rm -rf "$CHECK"; exit 0; }
if ! (cd "$CHECK" && timeout 900 /usr/local/bin/node --disable-warning=ExperimentalWarning --test tests/*.test.js >> "$LOG" 2>&1); then
  echo "$(date -u) tests FAILED for $NEW — staying on $CUR" >> "$LOG"
  git worktree remove --force "$CHECK"; exit 0
fi
git worktree remove --force "$CHECK"
git reset -q --hard "$NEW"
systemctl restart tawseela
for i in $(seq 1 30); do
  sleep 2
  if curl -fsS -o /dev/null http://127.0.0.1:8080/api/meta || curl -fsS -o /dev/null http://127.0.0.1:8080/api/migration/status; then
    echo "$(date -u) running $NEW" >> "$LOG"; exit 0
  fi
done
echo "$(date -u) $NEW did not start — rolling back to $CUR" >> "$LOG"
git reset -q --hard "$CUR"
systemctl restart tawseela
