/**
 * Takes the bound UDID, never simctl's `booted` alias: that could reboot another simulator. A clause: the caller adds
 * the lead-in and the full stop.
 */
export function rebootSimulatorAdvice(udid: string): string {
  return `reboot the simulator (\`xcrun simctl shutdown ${udid} && xcrun simctl boot ${udid}\`)`;
}
