import { readSearchText } from './search-text.js';

describe('readSearchText', () => {
  it('reads encoded text, and nothing when there is none', () => {
    expect(readSearchText(encodeURIComponent(' سعيد 5% '))).toBe('سعيد 5%');
    expect(readSearchText(undefined)).toBe('');
  });

  it('refuses text that is badly encoded or too long', () => {
    expect(() => readSearchText('5%')).toThrow('URI-encoded');
    expect(() => readSearchText('a'.repeat(201))).toThrow('too long');
  });
});
