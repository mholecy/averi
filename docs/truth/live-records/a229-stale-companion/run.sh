#!/bin/zsh
# A229's check on real sockets (the owner's; written with the change, not run by it: its sandbox refuses unix sockets
# and hides processes). Drives averi's IosAdapter (via-averi.ts), with the idb helper and with AVERI_IDB_HELPER=off:
#   stale     a companion that sent input before a reboot: averi names the cause; the command it gives, run as given,
#             recovers
#   unlinked  a companion ended by SIGTERM, its entry left: averi recovers by itself, the tap lands
#   killed    a companion ended by SIGKILL: what it leaves, and what averi says
# ONE scratch simulator, booted, which it reboots twice. Only that simulator's companion is stopped, and only its
# registry entry touched; the other entries are backed up and put back if anything here lost one.
# Prints PASS or FAIL a check, writes run.log.txt beside this script (no home path in it). Exit 0: every check passed;
# 1: one failed; 3: it could not run.
# usage: run.sh <udid>     outside a sandboxed shell, from anywhere
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
O=${0:A:h}; W=$O/../../../..; LOG=$O/run.log.txt; U=$1
STATE=/tmp/idb/state; SOCK=${STATE:h}/${U}_companion.sock; FAILS=0
say() { print -r -- "$*" | sed "s#$HOME#~#g" | tee -a $LOG; }
die() { say "ABORT: $*"; exit 3; }
pass() { say "PASS $1"; }
fail() { FAILS=$((FAILS + 1)); say "FAIL $1: got $(printf %q "$2"), want $(printf %q "$3")"; }
check() { [[ $2 == $3 ]] && pass "$1" || fail "$@"; }               # the same text
starts() { [[ $2 == $3* ]] && pass "$1" || fail "$@"; }
holds() { [[ $2 == *$3* ]] && pass "$1" || fail "$@"; }

[[ -n $U ]] || { echo "usage: run.sh <udid of a scratch simulator>"; exit 3; }
[[ $U =~ '^[0-9A-F]{8}(-[0-9A-F]{4}){3}-[0-9A-F]{12}$' ]] || { echo "ABORT: $U is no simulator udid"; exit 3; }
[[ $U != D8DACDE6-6352-437C-AA22-86FB06275C3F ]] || { echo "ABORT: $U is the owner's lab simulator; give a scratch one"; exit 3; }
xcrun simctl list devices booted | grep -F "($U)" | grep -q scratch || { echo "ABORT: $U is no booted simulator with 'scratch' in its name"; exit 3; }
sleep 30 & PROBE=$!
pgrep -f 'sleep 30' > /dev/null; SEES=$?; kill $PROBE 2>/dev/null
[[ $SEES == 0 ]] || { echo "ABORT: this shell cannot list processes (a sandbox?); run it in your own terminal"; exit 3; }
cd $W || exit 3
BACKUP=$(mktemp -t a229-registry) || exit 3
[[ -f $STATE ]] && cp $STATE $BACKUP
: > $LOG
finish() {
  pkill -f "idb_companion.*$U"; idb disconnect $U
  say "registry: $(python3 $O/registry.py restore $STATE $BACKUP $U)"; rm -f $BACKUP
}
trap finish EXIT; trap 'exit 3' INT TERM
say "commit $(git log -1 --format=%h); $(date '+%Y-%m-%d %H:%M:%S'); udid $U"

averi() { node --import tsx $O/via-averi.ts $U "$@" 2>&1; }
entry() { python3 $O/registry.py $1 $STATE $U; }
companions() { pgrep -f "idb_companion.*$U" | wc -l | tr -d ' '; }
ended() { for i in {1..50}; do [[ $(companions) == 0 ]] && break; sleep 0.1; done; companions; }
socket() { [[ -S $SOCK ]] && echo present || echo gone; }
reboot() { xcrun simctl shutdown $U; xcrun simctl boot $U || die "boot failed"; xcrun simctl bootstatus $U -b > /dev/null || die "bootstatus failed"; sleep 3; }
# Settings on its first page, General's centre read while a companion serves.
settings() {
  xcrun simctl terminate $U com.apple.Preferences 2>/dev/null; xcrun simctl launch $U com.apple.Preferences > /dev/null || die "Settings did not launch"
  sleep 4; XY=($(averi find General)); [[ ${#XY} == 2 ]] || die "no General row read: $XY"
}
landed() { sleep 2; [[ $(averi find About) == none ]] && echo no || echo yes; }

pkill -f "idb_companion.*$U"; ended > /dev/null; idb disconnect $U
for VIA in helper cli; do
  [[ $VIA == cli ]] && export AVERI_IDB_HELPER=off
  say "== $VIA: stale"
  check "$VIA: with no entry a tap starts a companion" "$(averi tap 5 5)" "tapped via $VIA"
  check "$VIA: one companion serves it after averi's process ended" "$(companions)" 1
  OLD=$(entry pid)
  reboot
  SAID=$(averi tap 5 5); say "$SAID"
  starts "$VIA: the first line names the reboot" "$SAID" "this simulator's idb companion was started before the simulator's last reboot"
  check "$VIA: averi stopped nothing" "$(entry pid) $(companions)" "$OLD 1"
  REMEDY=${${SAID%%$'\n'*}#*\`}; REMEDY=${REMEDY%\`*}
  WANT="pkill -f \"idb_companion.*$U\"; idb disconnect $U"
  check "$VIA: the remedy is this simulator's" "$REMEDY" "$WANT"
  [[ $REMEDY == $WANT ]] && zsh -c "$REMEDY"
  check "$VIA: the remedy ended the companion" "$(ended)" 0
  check "$VIA: the remedy cleared the entry" "$(entry pid)" none
  check "$VIA: the step repeated goes through" "$(averi tap 5 5)" "tapped via $VIA"

  say "== $VIA: unlinked"
  settings; OLD=$(entry pid)
  pkill -TERM -f "idb_companion.*$U"
  check "$VIA: SIGTERM ends the companion" "$(ended)" 0
  check "$VIA: SIGTERM leaves no socket file" "$(socket)" gone
  check "$VIA: the dead entry stays" "$(entry pid)" "$OLD"
  check "$VIA: averi recovers by itself" "$(averi tap $XY)" "tapped via $VIA"
  check "$VIA: the tap landed" "$(landed)" yes
  check "$VIA: one companion, a new one" "$(companions) $([[ $(entry pid) != $OLD ]] && echo new || echo old)" "1 new"

  say "== $VIA: killed"
  settings; OLD=$(entry pid)
  pkill -KILL -f "idb_companion.*$U"
  check "$VIA: SIGKILL ends the companion" "$(ended)" 0
  LEFT=$(socket); say "after SIGKILL the socket file is $LEFT, the entry's pid $(entry pid) (was $OLD)"
  SAID=$(averi tap $XY); say "$SAID"
  if [[ $LEFT == present ]]; then
    starts "$VIA: a socket file left behind is said, not recovered" "$SAID" "idb's registry names a companion for this simulator that is gone"
    holds "$VIA: idb says errno 61" "$SAID" "[Errno 61]"
    idb disconnect $U
    check "$VIA: after the disconnect the tap goes through" "$(averi tap $XY)" "tapped via $VIA"
  else
    check "$VIA: no socket file left: averi recovers" "$SAID" "tapped via $VIA"
  fi
  check "$VIA: the tap landed" "$(landed)" yes
done
xcrun simctl terminate $U com.apple.Preferences 2>/dev/null
say "$([[ $FAILS == 0 ]] && echo "PASS: every check" || echo "FAIL: $FAILS check(s)")"
[[ $FAILS == 0 ]]
