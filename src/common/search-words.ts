import { searchKey } from './fields.js';

/** The words of a search, each spelled as in the stored names. */
export const searchWords = (q: string) => searchKey(q).split(' ');
