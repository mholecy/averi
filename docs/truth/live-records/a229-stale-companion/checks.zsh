# run.sh's helpers, apart so tests/truth/a229-stale-companion.test.ts runs them on files of its own. They read $O (this
# folder), $LOG, $STATE, $BACKUP, $U and $SETTLE, count in $FAILS, and call averi() (via-averi.ts, or the test's).
say() { print -r -- "$*" | sed "s#$HOME#~#g" | tee -a $LOG; }
pass() { say "PASS $1"; }
fail() { FAILS=$((FAILS + 1)); say "FAIL $1: got $(printf %q "$2"), want $(printf %q "$3")"; }
check() { [[ $2 == $3 ]] && pass "$1" || fail "$@"; }               # the same text
starts() { [[ $2 == $3* ]] && pass "$1" || fail "$@"; }
holds() { [[ $2 == *$3* ]] && pass "$1" || fail "$@"; }
# General's page is open: its About row has a centre, two integers. A read that failed is no landing.
landed() {
  sleep $SETTLE
  local said="$(averi find About)"
  [[ $said =~ '^[0-9]+ [0-9]+$' ]] && pass "$1" || fail "$1" "$said" "the centre of General's About row"
}
# The other simulators' lost entries back (registry.py restore). The backup goes only when that worked.
put_back() {
  local said rc
  said="$(python3 $O/registry.py restore $STATE $BACKUP $U 2>&1)"; rc=$?
  say "registry: $said"
  if [[ $rc == 0 ]]; then rm -f $BACKUP; else say "registry: the restore FAILED; compare $STATE with the backup by hand; the backup is kept: ${BACKUP:t}, beside this script"; fi
}
