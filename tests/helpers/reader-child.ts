import { EventEmitter } from 'node:events';
import type { ReaderChild } from '../../src/adapters/android-reader-protocol.js';

/** A child that answers what it is told to: `on` maps a request's op to its answer, none leaving it unanswered. */
export class FakeReaderChild extends EventEmitter implements ReaderChild {
  readonly stdout = new EventEmitter();
  readonly stderr = new EventEmitter();
  readonly asked: string[] = [];
  readonly signals: string[] = [];
  readonly stdin;

  constructor(answers: Record<string, string>, o: { hello?: boolean; deaf?: boolean; pid?: number } = {}) {
    super();
    this.stdin = Object.assign(new EventEmitter(), {
      write: (line: string) => {
        this.asked.push(line.trim());
        const [id, op] = line.trim().split(' ');
        if (answers[op] !== undefined) this.say(`averi ${id} ${answers[op]}`);
      },
      end: () => {
        if (o.deaf !== true) queueMicrotask(() => this.emit('close', 0));
      },
    });
    if (o.hello !== false) queueMicrotask(() => this.say(`averi hello ok pid=${o.pid ?? 41} sdk=33 bytes=0\n\n`));
  }

  say(text: string): void {
    this.stdout.emit('data', Buffer.from(text));
  }

  kill(signal: 'SIGKILL'): void {
    this.signals.push(signal);
    this.emit('close', null);
  }
}
