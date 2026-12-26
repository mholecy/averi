/**
 * `stale`: the companion predates the simulator's last reboot, so every input fails while most reads work. `unlinked`:
 * its socket file is gone. `refused`: nothing listens at its address. ADR 0032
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
 * One line, as a flow quotes a failure's first line alone. Stop the companion before clearing its entry, or fb-idb
 * registers it again. `[i]db` keeps pkill from matching the shell that runs it.
 */
export function companionHeadline(trouble: CompanionTrouble, udid: string): string {
  return trouble === 'stale'
    ? "this simulator's idb companion was started before the simulator's last reboot and can no longer send input to it. " +
        `Run this outside a sandboxed shell, then repeat the step: \`pkill -f "[i]db_companion.*${udid}"; idb disconnect ${udid}\``
    : `idb's registry names a companion for this simulator that is gone. Run this, then repeat the step: \`idb disconnect ${udid}\``;
}

/** No command here: the registry may name the fresh companion by now. */
export const COMPANION_RECONNECTING = "this idb call was not sent: another averi call is reconnecting this simulator's idb companion; look at the screen before repeating the step";
