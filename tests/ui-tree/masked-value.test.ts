import { describe, expect, it } from 'vitest';
import type { UiNode } from '../../src/adapters/types.js';
import { allBullets, hasBullet, isMaskedValue, isPartlyMaskedReading, maskedTree } from '../../src/ui-tree/masked-value.js';

describe('masked-value — one owner for the mask characters', () => {
  it('isMaskedValue: a non-empty reading of mask characters only, any of • ● ∙ · *', () => {
    for (const masked of ['••••', '●●', '∙∙∙', '···', '***', '•●∙·*']) expect(isMaskedValue(masked)).toBe(true);
    for (const plain of ['', 'abc', '•••a', 'a*b']) expect(isMaskedValue(plain)).toBe(false);
  });

  it('hasBullet: a • or ● anywhere — a partly masked reading — but never * or ·, which are ordinary text too', () => {
    expect(hasBullet('•••••t')).toBe(true);
    expect(hasBullet('a●b')).toBe(true);
    expect(hasBullet('pa*ss·word')).toBe(false);
    expect(hasBullet('∙x')).toBe(false);
    expect(hasBullet('')).toBe(false);
  });

  it('isPartlyMaskedReading: a bullet but not all mask, on an input not said plain (ADR 0043, A103 and A157)', () => {
    for (const n of [{ role: 'textfield', secure: true }, { role: 'textfield' }]) expect(isPartlyMaskedReading(n, '•••••t')).toBe(true);
    expect(isPartlyMaskedReading({ role: 'textfield', secure: false }, '•••••t')).toBe(false);
    expect(isPartlyMaskedReading({ role: 'text' }, 'Visa •••• 4321')).toBe(false);
    for (const text of ['••••', '••∙∙', 'pa*ss', '']) expect(isPartlyMaskedReading({ role: 'textfield', secure: true }, text)).toBe(false);
  });

  it('allBullets: every character that is no • or ● a •, one per UTF-16 unit, so the length is kept', () => {
    expect(allBullets('•••••t')).toBe('••••••');
    expect(allBullets('●a😀∙*')).toBe('●•••••');
    expect(allBullets('')).toBe('');
  });

  it("maskedTree: a copy with every nested input's reading masked in part all bullets, label and value; the read tree as it was", () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    const pin: UiNode = { role: 'textfield', label: '•••t', identifier: 'pin', value: '•••t', rect, children: [], secure: true };
    const read: UiNode = { role: 'container', label: '•••t', identifier: null, value: null, rect, children: [{ role: 'container', label: null, identifier: null, value: null, rect, children: [pin] }] };
    const masked = maskedTree(read);
    expect(masked.label).toBe('•••t');
    expect(masked.children[0].children[0]).toEqual({ ...pin, label: '••••', value: '••••' });
    expect(Object.keys(masked.children[0].children[0])).toEqual(Object.keys(pin));
    expect(pin.value).toBe('•••t');
  });

  it('maskedTree: a label masked in part is printed all bullets though it is not the value, a whole mask as read', () => {
    const rect = { x: 0, y: 0, width: 10, height: 10 };
    const pin: UiNode = { role: 'textfield', label: '•ab', identifier: 'pin', value: '••••', rect, children: [] };
    expect(maskedTree(pin)).toEqual({ ...pin, label: '•••', value: '••••' });
  });
});
