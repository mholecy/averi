import { describe, expect, it } from 'vitest';
import { claimsTap, movedTap, replyKind } from '../../scripts/truth/replies.js';
import type { UiNode } from '../../src/adapters/types.js';
import { parseConfig } from '../../src/flow/config.js';
import { FlowEngine } from '../../src/flow/engine.js';
import { EngineSession } from '../../src/flow/launch.js';
import { fillField } from '../../src/interact/fill.js';
import { fillReply } from '../../src/interact/fill-text.js';
import { tapElement } from '../../src/interact/tap.js';
import { tapText } from '../../src/mcp/tool-text.js';
import { FakeAdapter, FAST, node, screen } from '../helpers/fake.js';

/** What a tap says of the control its target's centre lies on (tap-judgement.ts#Aim.landsOn), and a fill does not. */
describe('a control inside the target over its centre, as each verb says it', () => {
  const NAMED = 'its centre (200,300) is on textfield "Amount" (100,280 200x40) inside it, and either may have taken the tap';
  const fake = (): FakeAdapter => {
    const field = node({ role: 'textfield', identifier: 'amount', label: 'Amount', value: '', rect: { x: 100, y: 280, width: 200, height: 40 } });
    const row = node({ role: 'textfield', identifier: 'row', rect: { x: 50, y: 200, width: 300, height: 200 }, value: '', children: [field] });
    const device = new FakeAdapter({ s: screen(row) }, 's');
    const tap = device.tap.bind(device);
    device.tap = async (x, y) => {
      await tap(x, y);
      device.focused = row;
    };
    return device;
  };

  it('the tap: names it and says how to tap the target itself, after any other note', async () => {
    const device = fake();
    const tapped = await tapElement(device, 'id:row', FAST);
    expect(device.tapPoints).toEqual([{ x: 200, y: 300 }]);
    const reply = tapText('id:row', tapped);
    expect(reply).toBe(`Tapped id:row (${NAMED}; to press the target itself, tap x/y clear of that)`);
    expect(tapText('id:row', { ...tapped, note: 'a note' })).toBe(`Tapped id:row (a note; ${NAMED}; to press the target itself, tap x/y clear of that)`);
    // The live and golden judges read the new reply as a tap at the centre.
    expect([claimsTap(reply), replyKind(reply), movedTap(reply)]).toEqual([true, 'Tapped', false]);
  });

  it('a tap on a target that takes none of its own: the fact alone, no advice', async () => {
    const reply = async (marks: Partial<UiNode>) => {
      const field = node({ role: 'textfield', identifier: 'amount', label: 'Amount', rect: { x: 100, y: 280, width: 200, height: 40 }, ...marks });
      const row = node({ role: 'container', identifier: 'row', rect: { x: 50, y: 200, width: 300, height: 200 }, children: [field] });
      return tapText('id:row', await tapElement(new FakeAdapter({ s: screen(row) }, 's'), 'id:row', FAST));
    };
    const fact = 'its centre (200,300) is on textfield "Amount" (100,280 200x40) inside it';
    expect(await reply({})).toBe(`Tapped id:row (${fact})`);
    expect(await reply({ clickable: true })).toBe(`Tapped id:row (${fact}: the tap went to that)`);
  });

  const run = async (step: string): Promise<{ action: string; detail?: string }[]> => {
    const cfg = parseConfig(`\napp: { android: { package: md.bank.app } }\nflows:\n  f:\n    steps:\n      - ${step}\n`);
    return (await FlowEngine.run(cfg, fake(), { ...FAST, env: {}, session: new EngineSession() }, { flow: 'f' })).slice(1, -1);
  };

  it('a flow\'s tap: in its own trace line, with no ⚠', async () => {
    expect(await run('tap: { id: row }')).toEqual([{ action: 'tap', detail: `id:"row" (${NAMED})` }]);
  });

  it('a fill: nothing, in its reply and in a flow', async () => {
    const filled = await fillField(fake(), { id: 'row' }, 'x', FAST);
    expect(filled).not.toHaveProperty('landsOn');
    expect(fillReply(filled, 'id:row')).not.toContain('its centre');
    const trace = await run('fill: { id: row, value: "x" }');
    expect(trace.map((t) => t.action)).toEqual(['fill']);
    expect(trace[0].detail).not.toContain('its centre');
  });
});
