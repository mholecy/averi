interface Killable {
  kill(signal: 'SIGKILL'): unknown;
}

/** One exit hook for all: a hook per child would pass node's 10-listener warning. */
const liveChildren = new Set<Killable>();
let exitHookInstalled = false;

export function killOnExit(child: Killable): void {
  liveChildren.add(child);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.once('exit', killLiveChildren);
}

export function childGone(child: Killable): void {
  liveChildren.delete(child);
}

export function kill(child: Killable): void {
  try {
    child.kill('SIGKILL');
  } catch {
  }
}

export function killLiveChildren(): void {
  for (const child of liveChildren) kill(child);
  liveChildren.clear();
}
