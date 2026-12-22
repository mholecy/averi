/**
 * What a failed idb call says about the simulator's idb companion, and what the agent reads for it. fb-idb starts one
 * companion a simulator, keeps its address in a registry file on the host, and reuses whatever that names; averi reads
 * neither. Pure: every idb call goes through `idb.ts#runIdb`, whose recovery
 * (idb-recovery.ts) asks it on a failure only, and acts on the answer. Measured in
 * docs/adr/0032-a-persistent-idb-helper-runs-the-cli-in-process.md, amendment A229.
 *
 * - `stale`: the companion lives, and sent input before the simulator's last reboot. Its connection to the simulator's
 *   HID service ended with that boot, and it never opens another: every input fails, most reads work.
 * - `unlinked`: the registry names a unix socket whose file is gone. No client can reach that companion, alive or not,
 *   and fb-idb neither drops the entry nor starts another.
 * - `refused`: the registry names an address nothing listens on (a socket file left behind, or a TCP companion).
 *
 * Any other failed connect is none of these: `[Errno 1]`, a sandbox's refusal, says nothing of the companion.
 */
export type CompanionTrouble = 'stale' | 'unlinked' | 'refused';

const STALE = /^The dtuhidd connection \([^)]*\) has been invalidated/m;
const UNLINKED = /^Failed to connect to companion at address DomainSocketAddress\(path='[^'\n]*'\): \[Errno 2\]/m;
const REFUSED = /^Failed to connect to companion at address (?:DomainSocketAddress|TCPAddress)\(.*\[Errno 61\]/m;

export function companionTrouble(stderr: string): CompanionTrouble | undefined {
  if (STALE.test(stderr)) return 'stale';
  if (UNLINKED.test(stderr)) return 'unlinked';
  if (REFUSED.test(stderr)) return 'refused';
  return undefined;
}

/**
 * The cause and its remedy in one line, since a flow quotes a failure by its first line alone
 * (util/error-message.ts#errorHeadline). Every command names this simulator only: `idb kill` and a bare `pkill -f
 * idb_companion` stop every simulator's companion. The stale one is stopped before its entry is cleared: while it
 * listens, fb-idb finds its socket and registers it again. `[i]db` matches the companion's argv and not the pattern's own
 * text, so no shell running this same line is stopped.
 */
export function companionHeadline(trouble: CompanionTrouble, udid: string): string {
  return trouble === 'stale'
    ? "this simulator's idb companion was started before the simulator's last reboot and can no longer send input to it. " +
        `Run this outside a sandboxed shell, then repeat the step: \`pkill -f "[i]db_companion.*${udid}"; idb disconnect ${udid}\``
    : `idb's registry names a companion for this simulator that is gone. Run this, then repeat the step: \`idb disconnect ${udid}\``;
}

/**
 * For a call that ran out of time behind another's recovery, before any run of it connected. The entry may name the fresh
 * companion by now, so no command. A step may be several calls (ios.ts#typeText), so an earlier one may have landed.
 */
export const COMPANION_RECONNECTING = "this idb call was not sent: another averi call is reconnecting this simulator's idb companion; look at the screen before repeating the step";
