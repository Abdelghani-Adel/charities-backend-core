/** Keys never written to the audit log, at any depth. */
const SECRET_KEYS = new Set([
  'password',
  'passwordHash',
  'currentPassword',
  'newPassword',
  'token',
  'tokenHash',
]);

/**
 * Returns a JSON-safe copy with secrets removed. Dates become ISO strings,
 * BigInt and Decimal become strings.
 */
export function redactForAudit(value: unknown): unknown {
  if (value === null || value === undefined) return value ?? null;
  return JSON.parse(
    JSON.stringify(value, (key, v: unknown) => {
      if (SECRET_KEYS.has(key)) return undefined;
      if (typeof v === 'bigint') return v.toString();
      return v;
    }),
  );
}
