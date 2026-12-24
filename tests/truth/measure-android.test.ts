import { describe, expect, it } from 'vitest';
import { centreOf, rawNode, secureAttributes } from '../../scripts/truth/measure-android.js';

const FIELD = '<node index="0" text="" resource-id="lab.views-secure.word" class="android.widget.EditText" content-desc="" focused="true" password="true" hint="Password" drawing-order="1" bounds="[127,303][952,479]" />';
const DUMP = `<hierarchy rotation="0"><node index="0" resource-id="lab.views-secure.wordy" bounds="[0,0][1080,2220]">${FIELD}</node></hierarchy>`;

describe('what measure-android.ts reads of a raw dump', () => {
  it('the node of an id, whole and as dumped; none for an id the dump does not hold', () => {
    expect(rawNode(DUMP, 'lab.views-secure.word')).toBe(FIELD);
    expect(rawNode(DUMP, 'lab.views-secure')).toBeUndefined();
  });

  it('the attributes that may tell an empty field: an absent one is absent', () => {
    expect(secureAttributes(FIELD)).toEqual({ text: '', 'content-desc': '', focused: 'true', password: 'true', hint: 'Password' });
    expect(secureAttributes(FIELD.replace(' hint="Password"', ''))).not.toHaveProperty('hint');
    expect(secureAttributes(undefined)).toBeUndefined();
  });

  it('the centre of its bounds; no bounds throws', () => {
    expect(centreOf(FIELD)).toEqual({ x: 539.5, y: 391 });
    expect(() => centreOf('<node text="">')).toThrow('no bounds');
  });
});
