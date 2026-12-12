#!/bin/zsh
# The device batch for backlog rows A216, A218 and A214 (scripts/truth/a216-probe.ts), as the owner's lab runner runs
# it: UDID, OUT and SP set by the runner. It runs the probe from the agent's worktree (never main's tree), bounded at
# 25 minutes; a probe killed at that bound is followed by its put-back alone (`--putback`), which ends the lab's
# WebDriverAgent, proves port 8120 free and restores the simulator's domains from the state file the probe left.
WT=/Volumes/Workspaces/Projects/averi/.claude/worktrees/agent-a76811c24500f2032
export PATH=/opt/homebrew/opt/node@22/bin:$PATH
: ${UDID:?UDID not set} ${OUT:?OUT not set}
[[ $UDID == D8DACDE6-6352-437C-AA22-86FB06275C3F ]] || { echo "refused: $UDID is not the averi-lab simulator"; exit 2; }
cd "$WT" || exit 2
echo "a216-a218-a214: $(date +%T) from $WT at $(git rev-parse --short=8 HEAD), node $(node --version), out $OUT"
xcrun simctl list devices | grep -i "$UDID" || { echo "the lab simulator is not listed"; exit 2; }
xcrun simctl list devices | grep -i "$UDID" | grep -q Booted || { echo "the lab simulator is not booted: not started here (ask the owner)"; exit 2; }

node --import tsx scripts/truth/a216-probe.ts --udid "$UDID" --out "$OUT" > "$OUT/probe.log" 2>&1 &
pid=$!
bound=$((25 * 60)); waited=0
while kill -0 $pid 2>/dev/null && (( waited < bound )); do sleep 5; waited=$((waited + 5)); done
if kill -0 $pid 2>/dev/null; then
  echo "$(date +%T) the probe is past its ${bound} s bound: stopped, then put back"
  kill -TERM $pid; sleep 5; kill -KILL $pid 2>/dev/null
  pkill -f "scripts/truth/live.ts --udid $UDID"
  node --import tsx scripts/truth/a216-probe.ts --udid "$UDID" --out "$OUT" --putback >> "$OUT/probe.log" 2>&1
  echo "put-back exit $?"
  exit 1
fi
wait $pid; code=$?
echo "$(date +%T) probe exit $code"
cat "$OUT/summary.txt" 2>/dev/null
# The end state, read: no lab WebDriverAgent, port 8120 free, the lab app installed.
echo "--- end state"
pgrep -fl 'DerivedData/averi-wda-lab' || echo "no lab WebDriverAgent xcodebuild"
lsof -t -n -P -sTCP:LISTEN -i tcp:8120 || echo "port 8120 free"
xcrun simctl get_app_container "$UDID" dev.averi.lab app >/dev/null && echo "lab app installed"
xcrun simctl list devices | grep -c a214-throwaway | xargs -I{} echo "a214 throwaway simulators left: {}"
exit $code
