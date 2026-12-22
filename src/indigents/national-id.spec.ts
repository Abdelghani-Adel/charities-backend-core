import { nationalId, readNationalId } from './national-id.js';

describe('readNationalId', () => {
  it('reads the birth date and gender', () => {
    expect(readNationalId('28503123100457')).toEqual({
      birthDate: '1985-03-12',
      gender: 'male',
    });
    expect(readNationalId('30402293100882')).toEqual({
      birthDate: '2004-02-29',
      gender: 'female',
    });
  });

  it.each([
    ['too short', '2850312310045'],
    ['letters', '2850312310045a'],
    ['unknown century', '18503123100457'],
    ['month 13', '28513123100457'],
    ['30 February', '28502303100457'],
    ['unknown governorate', '28503129900457'],
    ['born in the future', '39912313100457'],
  ])('refuses %s', (_, id) => {
    expect(readNationalId(id)).toBeNull();
  });

  it('accepts Arabic digits and spaces', () => {
    expect(nationalId.parse('٢٨٥٠٣١٢ ٣١٠٠٤٥٧')).toBe('28503123100457');
  });
});
