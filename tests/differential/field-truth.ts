import type { FieldTruth } from '../../scripts/truth/schema.js';

export const field = (tag: string, y: number, over: Partial<FieldTruth> = {}): FieldTruth => ({
  tag,
  id: `lab.f.${tag}`,
  kind: 'text',
  title: tag,
  titleId: `lab.f.${tag}.title`,
  frame: { x: 20, y, width: 362, height: 34 },
  value: '',
  focused: false,
  error: null,
  ...over,
});
