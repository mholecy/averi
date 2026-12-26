import { IDB_TYPEABLE, idbTypingRefusal } from '../../src/adapters/ios-typing.js';
import type { IosTreeSource } from '../../src/adapters/ios-tree-source.js';

export const IDB_TYPING: Pick<IosTreeSource, 'typeable' | 'typeWide'> = {
  typeable: IDB_TYPEABLE,
  typeWide: (text) => Promise.reject(new Error(idbTypingRefusal(text))),
};
