# BUG (fixed, the real-socket check open): on iOS, after a simulator reboot, every tap and fill fails on an idb companion still bound to the earlier boot, and averi passes idb's raw error through with no cause or remedy; killing the companion alone does not recover, since idb's registry still names it

**Found 2026-12-20** by an agent verifying a React Native app through the installed averi 1.0.0 (npm), on macOS
(Darwin 27.3), Xcode 27.3, an iPhone 17 simulator (iOS 27), `app.ios.treeSource: wda` in averi.yaml. Reported from
the consumer side. Nothing was reproduced in the lab.

> **Status (2026-12-22, A229): fixed**, the owner's run on real sockets open
> (docs/truth/live-records/a229-stale-companion/run.sh). ADR 0032's A229 amendment has the measurements and the design.
> Held: both errors, the reboot as the cause, the registry entry blocking recovery, `select_device` not helping. Not
> held: the companion need not be days old (seconds are enough), and only one that sent input before the reboot fails.
> `idb kill`, proposed below, is no remedy: it stops every simulator's companion, and leaves some running unregistered
> when one is already gone. A bare `pkill -f idb_companion` stops every one too. The order matters: stop the companion,
> then clear the entry. The text below is the report as it came.

## Observed

After the simulator was rebooted, tree reads through WebDriverAgent still worked, but every tap and fill failed with
idb's own error, passed through by averi unchanged:

```
The dtuhidd connection (com.apple.coredevice.feature.remote.hid.digitizer) has been invalidated; events sent on it
would be discarded; releasing the gesture then failed: …
```

`select_device` on the same simulator did not recover. The agent then searched the macOS unified log to find the
cause. An `idb_companion` started two days earlier (2026-12-17) was still running, bound to the simulator's pre-reboot
launch session (`SimLaunchHost invalidated liblaunch UUID …, removing from local state`). The idb client reuses a
running companion, so every HID event went to the dead session.

**Stage 2.** `pkill -f idb_companion` killed the stale companion, and recovery still failed. The next tap errored with:

```
Failed to connect to companion … <udid>_companion.sock: No such file or directory
```

idb's registry file `/tmp/idb/state` still listed the dead companion (its pid and socket path). The idb client trusted
that entry and did not start a new companion. Input recovered only once the entry was cleared as well, and the client
then started a fresh companion.

The agent's shell was sandboxed and could neither see nor signal a process it had not started, so the user had to run
the kill by hand. With a clear error, the agent could have handed the user the right commands at once instead of
spending its time in the system log.

## What averi does today (verified in src/ and dist/ at 1.0.0)

- averi does not start `idb_companion`. The one process it spawns for idb is its helper, a Python process running
  fb-idb's client in-process (src/adapters/idb-helper.ts:323, dist/adapters/idb-helper.js:264). Starting and
  reusing a companion is fb-idb's job, through its `/tmp/idb/state` registry.
- Input goes through `runIdb`: `tap` (src/adapters/ios.ts:699-701), `longPress` (:722), `swipe` (:753-757) and
  `typeText` → `idbText` (:759-785). A helper answer with a nonzero code throws an `ExecError` carrying idb's stderr
  as it came (src/adapters/idb.ts:181, dist/adapters/idb.js:161). The CLI path is exec's error (src/adapters/idb.ts:188,
  dist :169). The module states this outright: "nothing in averi matches idb's input errors by text"
  (src/adapters/idb.ts:83, dist/adapters/idb.js:79).
- No match in src/, dist/, skill/, SETUP.md or README.md for `dtuhidd`, `hid.digitizer`, `has been invalidated`,
  `Failed to connect to companion`, `companion.sock`, `/tmp/idb`, `idb/state`, `idb kill`, `idb connect` or
  `idb disconnect`. averi neither reads idb's registry nor recognises either error.
- `select_device` on the simulator already bound evicts the adapter only when it fell back to idb
  (src/mcp/registry.ts:176, dist/mcp/registry.js:134). Under a pinned `treeSource: wda`, nothing is torn down, not
  even the helper. Evicting it would not help either: a new helper reaches the same companion through the same
  registry entry.
- There is a precedent for an idb failure carrying a remedy. A failed `idb screenshot` gets `idbCaptureRemedy`
  ("check that its idb companion (idb_companion) is running and that `idb list-targets` lists the simulator as
  Booted", src/adapters/ios.ts:50-53), but input gets nothing comparable.
- The tools' own contract says a refusal "names its cause and remedy" (src/mcp/tools.ts:213, dist/mcp/tools.js:179).
  This failure is not a refusal in averi's sense, since averi did not judge the step. Still, the agent reads it the
  same way, and it got neither a cause nor a remedy.
- skill/references/troubleshooting.md mentions restarting idb_companion only for the wedged accessibility service
  (:25-26). SETUP.md's troubleshooting covers the idb helper and idb screenshots (:368-380), but neither file covers
  a companion bound to an earlier boot or a stale registry entry.

## Why it matters

A simulator reboot is routine, and averi's own advice for the wedged-accessibility case is a reboot
(troubleshooting.md:26). Any long-lived companion across a reboot then breaks all iOS input, while the tree keeps
reading normally under WDA, so the screen looks healthy. The raw text names an Apple CoreDevice service and points
nowhere near idb. Stage 2's error misleads the other way: it looks like a companion that is simply gone, when idb is
refusing to replace it.

## Remedies (owner's choice, in priority order)

1. **Name the cause and remedy on input.** On `tap`, `longPress`, `swipe`, `type_text` and a flow's `fill:`/`type:`,
   recognise both errors and fail with a message saying what happened:
   - `dtuhidd connection … has been invalidated`: the idb companion serving this simulator is bound to an earlier
     boot of it.
   - `Failed to connect to companion … _companion.sock: No such file or directory`: idb's registry
     (`/tmp/idb/state`) still names a companion that is gone.

   The remedy has to cover both stages: stop the stale companion (`idb kill`, or `pkill -f idb_companion`) **and**
   clear its registry entry (`idb disconnect <udid>`, or remove the entry from `/tmp/idb/state`), then repeat the step.
   The idb client then starts a fresh companion. Say that it may need to run outside a sandboxed agent shell. This
   is the fix that matters most: the user had to act by hand anyway.
2. **Optionally, detect the mismatch and recover.** On `select_device`, or on the first such error, compare the
   companion's start time with the simulator's boot time, and check the pid and socket that `/tmp/idb/state` lists for
   the UDID (a dead pid, or a socket path that does not exist, is the stage-2 state). Recover with `idb kill` /
   `idb disconnect` where averi is allowed to. Note that averi does not own the companion, so killing one another tool
   started would be a new kind of side effect (compare ADR 0032 and the WDA ownership guard in
   docs/bugs/2026-09-18-wda-orphan-after-server-restart.md).
3. **Document it.** Add an entry to skill/references/troubleshooting.md, keyed by both error lines, and a line to
   SETUP.md's Troubleshooting beside the idb helper and screenshot entries.

## Repro (not run in the lab)

Start an `idb_companion` for a booted simulator (any idb call does). Reboot the simulator (`xcrun simctl shutdown`
then `boot`) and leave the companion running. Call `tap` through averi: expect the dtuhidd error. Then
`pkill -f idb_companion` and `tap` again: expect `Failed to connect to companion … No such file or directory` until
`/tmp/idb/state` is cleared. It is not yet measured whether the first stage needs a companion several days old or
any companion that lives across a reboot.
