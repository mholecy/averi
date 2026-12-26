import { describe, expect, it } from 'vitest';
import { describeElementSpec, type ElementSpec } from '../../src/ui-tree/element-spec.js';

/** The value of a fill may be a credential: it must not reach a trace line. */
describe('describeElementSpec', () => {
  it('says every selector field set, in the order the spec gives them, and skips the unset ones', () => {
    expect(describeElementSpec({ id: 'login_button', role: 'button' })).toBe('id:"login_button" role:"button"');
    expect(describeElementSpec({ role: 'button', text: 'Log in' })).toBe('role:"button" text:"Log in"');
    expect(describeElementSpec({ id: 'x', label: undefined })).toBe('id:"x"');
  });

  it('A104: an unstripped `{ id, value }` payload says the id alone — never the value, nor `clear` or `timeout`', () => {
    const payload = { id: 'password', value: 'hunter2', clear: true, timeout: '5s' } as ElementSpec;
    expect(describeElementSpec(payload)).toBe('id:"password"');
  });
});
