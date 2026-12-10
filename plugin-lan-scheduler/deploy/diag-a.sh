#!/usr/bin/env bash
set -u
echo "== service =="
systemctl --user is-active dsh-lan-a || true
pid=$(systemctl --user show dsh-lan-a -p MainPID --value)
echo "pid=$pid"
echo "== env =="
if [ -r "/proc/$pid/environ" ]; then
  tr '\0' '\n' < "/proc/$pid/environ" | grep -E 'LAN_SCHED|DSH_HOME' || echo 'no LAN_SCHED env'
else
  echo "cannot read /proc/$pid/environ"
fi
echo "== listeners =="
ss -ltn | grep -E ':(3093|3081|3091)' || echo 'none of 3093/3081/3091 listening'
echo "== journal lan lines =="
journalctl --user -u dsh-lan-a -n 300 --no-pager 2>/dev/null | grep -iE 'lan.?scheduler|http.?write|3093|LAN_SCHED' | tail -20 || echo 'no lan lines in journal'
echo "== plugin file =="
stat -c '%y %s %n' /home/orphic/dsh-lan-scheduler/lib/index.js /home/orphic/dsh-lan-scheduler/lib/http-write-api.js 2>&1
grep -n 'LAN_SCHED_HTTP\|createWriteApi' /home/orphic/dsh-lan-scheduler/lib/index.js | head
echo "== profile resolution =="
readlink -f /home/orphic/.dsh-lan-a/profiles/lan/node_modules/@local/dsh-lan-scheduler
echo "== package version =="
grep '"version"' /home/orphic/dsh-lan-scheduler/package.json | head -1
