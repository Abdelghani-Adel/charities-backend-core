import { AuditService } from '../src/audit/audit.service.js';
import { type TestApp, createTestApp, createUser } from './helpers.js';

describe('Audit log (e2e)', () => {
  let t: TestApp;
  let audit: AuditService;
  beforeAll(async () => {
    t = await createTestApp();
    audit = t.app.get(AuditService);
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('writes the entry with the change and redacts secrets', async () => {
    const user = await createUser(t.prisma, { role: 'admin' });
    await t.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: user.id },
        data: { fullName: 'Renamed' },
      });
      await audit.record(
        {
          action: 'user.updated',
          entityType: 'user',
          entityId: user.id,
          actorId: user.id,
          before: user,
          after: { fullName: 'Renamed', passwordHash: 'secret' },
        },
        tx,
      );
    });
    const entry = await t.prisma.auditLog.findFirstOrThrow({
      where: { action: 'user.updated', entityId: user.id },
    });
    expect(entry.after).toEqual({ fullName: 'Renamed' });
    expect(JSON.stringify(entry.before)).not.toContain('argon2');
  });

  it('rolls the entry back with a failed change', async () => {
    const user = await createUser(t.prisma, { role: 'admin' });
    await expect(
      t.prisma.$transaction(async (tx) => {
        await audit.record(
          {
            action: 'user.rollback_probe',
            entityType: 'user',
            entityId: user.id,
            actorId: user.id,
          },
          tx,
        );
        throw new Error('change failed');
      }),
    ).rejects.toThrow('change failed');
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'user.rollback_probe' },
      }),
    ).toBe(0);
  });

  it('cannot be edited or deleted', async () => {
    await audit.record({
      action: 'probe.append_only',
      entityType: 'probe',
      actorId: null,
    });
    await expect(
      t.prisma.auditLog.updateMany({
        where: { action: 'probe.append_only' },
        data: { action: 'changed' },
      }),
    ).rejects.toThrow(/append-only/);
    await expect(
      t.prisma.auditLog.deleteMany({ where: { action: 'probe.append_only' } }),
    ).rejects.toThrow(/append-only/);
  });
});
