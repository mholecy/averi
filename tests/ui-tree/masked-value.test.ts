import { describe, expect, it } from 'vitest';
import { allBullets, hasBullet, isMaskedValue, isPartlyMaskedReading } from '../../src/ui-tree/masked-value.js';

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
});
