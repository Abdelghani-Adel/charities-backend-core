import { PasswordService, passwordProblem } from './password.service.js';

describe('passwordProblem', () => {
  it('accepts 10+ characters that are not the username', () => {
    expect(passwordProblem('long enough pass', 'sara')).toBeNull();
  });
  it('rejects short passwords, the username, and overly long input', () => {
    expect(passwordProblem('short', 'sara')).toBe('too_short');
    expect(passwordProblem('SaraAhmed99', 'saraahmed99')).toBe(
      'same_as_username',
    );
    expect(passwordProblem('x'.repeat(201), 'sara')).toBe('too_long');
  });
});

describe('PasswordService', () => {
  const service = new PasswordService();
  it('hashes with argon2id and verifies', async () => {
    const hash = await service.hash('correct horse battery');
    expect(hash.startsWith('$argon2id$')).toBe(true);
    expect(await service.verify(hash, 'correct horse battery')).toBe(true);
    expect(await service.verify(hash, 'wrong')).toBe(false);
  });
  it('treats a malformed hash as a mismatch', async () => {
    expect(await service.verify('not-a-hash', 'x')).toBe(false);
  });
});
