import { randomInt } from 'node:crypto';
import { AuditService } from '../src/audit/audit.service.js';
import type { AuditAction } from '../src/audit/audit.actions.js';
import type { AdminPermissionKey } from '../src/generated/prisma/enums.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

const nationalId = () => String(randomInt(1e13, 9e13));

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
            action: 'user.rollback_probe' as AuditAction,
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
      action: 'probe.append_only' as AuditAction,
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

  describe('page', () => {
    const viewer = async (...grants: AdminPermissionKey[]) =>
      login(
        t,
        (
          await createUser(t.prisma, {
            role: 'admin',
            grants: ['audit_view', ...grants],
          })
        ).username,
      );
    const read = async (cookie: string, query: string) =>
      (
        await t
          .http()
          .get(`/api/audit-log?${query}`)
          .set('Cookie', cookie)
          .expect(200)
      ).body;

    it('leaves out what is no longer kept from old entries', async () => {
      const actor = await createUser(t.prisma, { role: 'admin' });
      const removed = {
        monthlyIncome: 900,
        healthConditions: 'x',
        consentGiven: true,
      };
      await t.prisma.auditLog.create({
        data: {
          actorId: actor.id,
          action: 'indigent.created',
          entityType: 'indigent',
          after: { fullName: 'هدى سالم', ...removed },
        },
      });
      const { items } = await read(await viewer(), `actorId=${actor.id}`);
      expect(items[0].changes).toEqual([
        { field: 'fullName', before: null, after: 'هدى سالم' },
      ]);
    });

    it('shows who did what, with names in place of ids', async () => {
      const charity = await createCharity(t.prisma);
      const actor = await createUser(t.prisma, {
        role: 'charity_owner',
        charityId: charity.id,
      });
      const cookie = await login(t, actor.username);
      const category = await t.prisma.aidCategory.findFirstOrThrow({
        where: { unitType: 'money', isActive: true },
      });
      const person = await t.prisma.indigent.create({
        data: {
          nationalId: nationalId(),
          fullName: 'هدى سالم',
          searchName: 'هدي سالم',
          birthDate: new Date('1980-01-01'),
          gender: 'female',
        },
      });
      for (const visibility of ['public', 'private'])
        await t
          .http()
          .post('/api/aid')
          .set('Cookie', cookie)
          .send({
            people: [{ indigentId: person.id, reason: 'حالة طارئة' }],
            categoryId: category.id,
            value: 250,
            aidDate: '2026-12-01',
            visibility,
          })
          .expect(201);
      await t
        .http()
        .post('/api/abuse-reports')
        .set('Cookie', cookie)
        .send({ indigentId: person.id, type: 'other', description: 'تفاصيل' })
        .expect(201);

      const limited = await read(await viewer(), `actorId=${actor.id}`);
      expect(limited).toMatchObject({ total: 3, pageSize: 25 });
      const [report, privateAid, publicAid] = limited.items;
      // Neither the person nor the details of what they may not see
      for (const entry of [report, privateAid])
        expect(entry).toMatchObject({
          hidden: true,
          subject: null,
          changes: [],
          actor: { id: actor.id, charity: { id: charity.id } },
        });
      expect(publicAid).toMatchObject({
        action: 'aid.recorded',
        hidden: false,
        subject: { nameAr: 'هدى سالم', indigentId: person.id },
      });
      expect(publicAid.changes).toEqual(
        expect.arrayContaining([
          { field: 'amount', before: null, after: 250 },
          {
            field: 'categoryId',
            before: null,
            after: { nameAr: category.nameAr, nameEn: category.nameEn },
          },
        ]),
      );

      const full = await read(
        await viewer('reports_view_all', 'abuse_moderate'),
        `actorId=${actor.id}`,
      );
      expect(full.items.map((one: { hidden: boolean }) => one.hidden)).toEqual([
        false,
        false,
        false,
      ]);

      const byGroup = await read(
        await viewer(),
        `actorId=${actor.id}&group=sign_in`,
      );
      expect(byGroup.items).toMatchObject([{ action: 'auth.login' }]);
      const later = await read(
        await viewer(),
        `actorId=${actor.id}&from=2099-01-01`,
      );
      expect(later.total).toBe(0);
    });

    it('is closed without the permission', async () => {
      const admin = await createUser(t.prisma, {
        role: 'admin',
        grants: ['reports_view_all'],
      });
      const cookie = await login(t, admin.username);
      for (const path of ['/api/audit-log', '/api/audit-log/users'])
        await t.http().get(path).set('Cookie', cookie).expect(403);
      const allowed = await viewer();
      const users = await t
        .http()
        .get('/api/audit-log/users')
        .set('Cookie', allowed)
        .expect(200);
      expect(JSON.stringify(users.body)).not.toContain('argon2');
      await t
        .http()
        .get('/api/audit-log?group=nope')
        .set('Cookie', allowed)
        .expect(400);
    });
  });
});
