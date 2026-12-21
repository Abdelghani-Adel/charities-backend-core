import { redactForAudit } from './redact.js';

describe('redactForAudit', () => {
  it('drops secrets at any depth and makes values JSON-safe', () => {
    const at = new Date('2026-12-21T10:00:00Z');
    expect(
      redactForAudit({
        id: 1n,
        passwordHash: 'h',
        nested: { newPassword: 'p', name: 'x' },
        at,
      }),
    ).toEqual({
      id: '1',
      nested: { name: 'x' },
      at: '2026-12-21T10:00:00.000Z',
    });
  });
});
