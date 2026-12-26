import { unseen, type Eyes } from '../../src/ui-tree/eyes.js';

export const NO_EYES: Eyes = {
  fully: async (question) => unseen(question, 'no screenshot was taken'),
  order: async () => [],
};
