import { randomUUID } from 'node:crypto';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  loginSuperAdmin,
} from './helpers.js';

const newEmployee = () => ({
  fullName: 'منى سعيد',
  phone: '٠١٢ ٣٣٣٣ ٢٢٢٢',
  username: `emp-${randomUUID().slice(0, 12)}`,
  password: 'initial-pass-1',
});

describe('Charity employees (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  const send = (
    method: 'get' | 'post' | 'patch' | 'put',
    path: string,
    cookie: string,
    body?: object,
  ) => t.http()[method](`/api${path}`).set('Cookie', cookie).send(body);

  async function ownerOfNewCharity() {
    const charity = await createCharity(t.prisma);
    const owner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: charity.id,
    });
    return {
      charity,
      owner,
      cookie: await login(t, owner.username),
      users: `/charities/${charity.id}/users`,
    };
  }

  it('lets an owner add, edit, deactivate and reactivate an employee', async () => {
    const { owner, charity, cookie, users } = await ownerOfNewCharity();
    const body = newEmployee();
    const { id } = (await send('post', users, cookie, body).expect(201)).body;

    const page = (await send('get', users, cookie).expect(200)).body;
    expect(page).toMatchObject({ total: 2, pageSize: 25 });
    const listed = page.items;
    expect(listed.map((u: { id: string }) => u.id)).toEqual([owner.id, id]);
    expect(listed[1]).toMatchObject({
      phone: '012 3333 2222',
      role: 'charity_employee',
      mustChangePassword: true,
    });
    expect(listed[1].passwordHash).toBeUndefined();
    const saved = await t.prisma.user.findUniqueOrThrow({ where: { id } });
    expect(saved).toMatchObject({
      charityId: charity.id,
      createdById: owner.id,
    });

    await send('patch', `/users/${id}`, cookie, {
      fullName: 'منى علي',
    }).expect(204);
    await send('patch', `/users/${id}`, cookie, {
      fullName: 'منى علي',
    }).expect(204); // no change, no entry
    await send('post', `/users/${id}/deactivate`, cookie).expect(204);
    await t
      .http()
      .post('/api/auth/login')
      .send({ username: body.username, password: body.password })
      .expect(401);
    await send('post', `/users/${id}/activate`, cookie).expect(204);
    await login(t, body.username, body.password);

    const actions = await t.prisma.auditLog.findMany({
      where: { entityId: id, actorId: owner.id },
      orderBy: { createdAt: 'asc' },
    });
    expect(actions.map((a) => a.action)).toEqual([
      'user.created',
      'user.updated',
      'user.deactivated',
      'user.activated',
    ]);
  });

  it('lets an owner reset passwords of their own employees only', async () => {
    const mine = await ownerOfNewCharity();
    const other = await createCharity(t.prisma);
    const reset = (id: string) =>
      send('post', `/users/${id}/reset-password`, mine.cookie, {
        newPassword: 'another-pass-2',
      });
    const employee = await createUser(t.prisma, {
      role: 'charity_employee',
      charityId: mine.charity.id,
    });
    const theirs = await createUser(t.prisma, {
      role: 'charity_employee',
      charityId: other.id,
    });
    const coOwner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: mine.charity.id,
    });
    const old = await login(t, employee.username);

    await reset(employee.id).expect(204);
    await send('get', '/auth/me', old).expect(401);
    const fresh = await login(t, employee.username, 'another-pass-2');
    const me = await send('get', '/auth/me', fresh).expect(200);
    expect(me.body.mustChangePassword).toBe(true);

    await reset(theirs.id).expect(404);
    await reset(coOwner.id).expect(403);
    await reset(mine.owner.id).expect(403);
    await send('post', `/users/${employee.id}/reset-password`, fresh, {
      newPassword: 'another-pass-3',
    }).expect(403);
  });

  it('ignores a role or charity sent by the client', async () => {
    const mine = await ownerOfNewCharity();
    const other = await createCharity(t.prisma);
    const res = await send('post', mine.users, mine.cookie, {
      ...newEmployee(),
      role: 'super_admin',
      charityId: other.id,
    });
    if (res.status === 201) {
      const saved = await t.prisma.user.findUniqueOrThrow({
        where: { id: res.body.id },
      });
      expect(saved.role).toBe('charity_employee');
      expect(saved.charityId).toBe(mine.charity.id);
    } else expect(res.status).toBe(400);
  });

  it('keeps an owner inside their own charity', async () => {
    const mine = await ownerOfNewCharity();
    const other = await ownerOfNewCharity();
    const theirs = await createUser(t.prisma, {
      role: 'charity_employee',
      charityId: other.charity.id,
    });
    await send('get', other.users, mine.cookie).expect(404);
    await send('post', other.users, mine.cookie, newEmployee()).expect(404);
    await send('patch', `/users/${theirs.id}`, mine.cookie, {
      fullName: 'x',
    }).expect(404);
    // An owner's own account is the administration's to change
    await send('patch', `/users/${mine.owner.id}`, mine.cookie, {
      fullName: 'x',
    }).expect(403);
  });

  it('refuses employees and admins without the permission', async () => {
    const { charity, users } = await ownerOfNewCharity();
    const employee = await createUser(t.prisma, {
      role: 'charity_employee',
      charityId: charity.id,
    });
    const admin = await createUser(t.prisma, { role: 'admin' });
    for (const { username } of [employee, admin]) {
      const cookie = await login(t, username);
      await send('get', users, cookie).expect(403);
      await send('post', users, cookie, newEmployee()).expect(403);
      await send('patch', `/users/${employee.id}`, cookie, {
        fullName: 'x',
      }).expect(403);
    }
  });

  it('lets an admin who manages charities add employees to any charity', async () => {
    const { users, owner } = await ownerOfNewCharity();
    const admin = await createUser(t.prisma, {
      role: 'admin',
      grants: ['charities_manage'],
    });
    const cookie = await login(t, admin.username);
    const body = newEmployee();
    await send('post', users, cookie, body).expect(201);
    const taken = await send('post', users, cookie, body).expect(409);
    expect(taken.body.details).toEqual({ field: 'username' });
    await send('patch', `/users/${owner.id}`, cookie, {
      phone: '010 1111 2222',
    }).expect(204);
    await send(
      'post',
      `/charities/${randomUUID()}/users`,
      cookie,
      newEmployee(),
    ).expect(404);
  });

  describe('permissions of one employee', () => {
    const USUAL = [
      'indigents.search',
      'indigents.request',
      'aid.record',
      'abuse.report',
      'fundraising.contribute',
      'reports.view_own',
    ];
    const ALL = [...USUAL, 'fundraising.manage', 'distributions.manage'];
    const grant = (id: string, cookie: string, permissions: string[]) =>
      send('put', `/users/${id}/permissions`, cookie, { permissions });
    const permissionsOf = async (cookie: string): Promise<string[]> =>
      (await send('get', '/auth/me', cookie).expect(200)).body.permissions;

    async function withEmployees() {
      const mine = await ownerOfNewCharity();
      const make = () =>
        createUser(t.prisma, {
          role: 'charity_employee',
          charityId: mine.charity.id,
        });
      const employee = await make();
      const colleague = await make();
      return {
        ...mine,
        employee,
        colleague,
        theirs: await login(t, employee.username),
      };
    }
    const newDistribution = async () => ({
      name: 'كراتين',
      date: new Date().toISOString().slice(0, 10),
      categoryId: (await t.prisma.aidCategory.findFirstOrThrow()).id,
      value: 1,
      visibility: 'public',
    });

    it('lets an owner give and take them back, one employee at a time', async () => {
      const { owner, cookie, users, employee, colleague, theirs } =
        await withEmployees();
      const body = await newDistribution();
      await send('post', '/distributions', theirs, body).expect(403);

      await grant(employee.id, cookie, ALL).expect(204);
      await grant(employee.id, cookie, [...ALL, ...ALL]).expect(204); // no change, no entry
      // Without signing in again
      expect(await permissionsOf(theirs)).toEqual(expect.arrayContaining(ALL));
      await send('post', '/distributions', theirs, body).expect(201);

      const { items } = (await send('get', users, cookie).expect(200)).body;
      const listed = new Map<string, string[]>(
        items.map((u: { id: string; permissions: string[] }) => [
          u.id,
          u.permissions.toSorted(),
        ]),
      );
      expect(listed.get(employee.id)).toEqual(ALL.toSorted());
      expect(listed.get(colleague.id)).toEqual(USUAL.toSorted());
      expect(listed.get(owner.id)).toEqual([]);

      const fewer = [...USUAL, 'fundraising.manage'];
      await grant(employee.id, cookie, fewer).expect(204);
      await send('post', '/distributions', theirs, body).expect(403);
      expect(await permissionsOf(theirs)).toContain('fundraising.manage');

      const entries = await t.prisma.auditLog.findMany({
        where: { entityId: employee.id, action: 'user.permissions_changed' },
        orderBy: { id: 'asc' },
      });
      expect(entries.map((e) => [e.actorId, e.after])).toEqual([
        [owner.id, { permissions: ALL.toSorted() }],
        [owner.id, { permissions: fewer.toSorted() }],
      ]);
    });

    it('switches off what every employee can do', async () => {
      const { cookie, employee, theirs, colleague } = await withEmployees();
      const ask = (method: 'get' | 'post', path: string, body?: object) =>
        send(method, path, theirs, body);
      const without = (...off: string[]) =>
        grant(
          employee.id,
          cookie,
          USUAL.filter((p) => !off.includes(p)),
        ).expect(204);

      // Refused for the empty body, not for the permission
      await ask('post', '/abuse-reports', {}).expect(400);
      await without('abuse.report');
      await ask('post', '/abuse-reports', {}).expect(403);

      await ask('post', '/indigent-requests', {}).expect(400);
      await ask('post', '/indigent-requests/edit', {}).expect(400);
      await without('indigents.request');
      await ask('post', '/abuse-reports', {}).expect(400);
      await ask('post', '/indigent-requests', {}).expect(403);
      await ask('post', '/indigent-requests/edit', {}).expect(403);
      await ask('get', '/indigent-requests').expect(200);

      await ask('get', '/reports/charity').expect(200);
      await without('reports.view_own');
      for (const part of ['', '/people', '/records'])
        await ask('get', `/reports/charity${part}`).expect(403);

      await without('aid.record');
      await ask('get', '/aid').expect(403);
      expect((await ask('get', '/dashboard/charity').expect(200)).body).toEqual(
        {
          people: null,
          aidThisMonth: null,
          latestAid: null,
          requests: { pending: 0, toComplete: 0 },
          openCases: expect.any(Number),
        },
      );

      await grant(employee.id, cookie, []).expect(204);
      expect(await permissionsOf(theirs)).toEqual([]);
      for (const path of ['/indigents', '/fundraising', '/abuse-reports'])
        await ask('get', path).expect(403);
      expect(
        Object.values(
          (await ask('get', '/dashboard/charity').expect(200)).body,
        ).every((part) => part === null),
      ).toBe(true);
      await ask('get', '/notifications').expect(200);

      await grant(employee.id, cookie, USUAL).expect(204);
      expect(await permissionsOf(theirs)).toEqual(USUAL.toSorted());
      const other = await login(t, colleague.username);
      expect(await permissionsOf(other)).toEqual(USUAL.toSorted());
    });

    it('refuses a permission without the one it needs', async () => {
      const { cookie, employee } = await withEmployees();
      for (const alone of [
        ['abuse.report'],
        ['indigents.search', 'distributions.manage'],
      ])
        await grant(employee.id, cookie, alone).expect(400);
    });

    it('can be chosen for a new employee', async () => {
      const { cookie, users } = await ownerOfNewCharity();
      const added = async (permissions?: string[]) => {
        const { id } = (
          await send('post', users, cookie, {
            ...newEmployee(),
            permissions,
          }).expect(201)
        ).body;
        const { items } = (await send('get', users, cookie).expect(200)).body;
        return items
          .find((u: { id: string }) => u.id === id)
          .permissions.toSorted();
      };
      expect(await added()).toEqual(USUAL.toSorted());
      expect(await added(['indigents.search'])).toEqual(['indigents.search']);
      expect(await added(ALL)).toEqual(ALL.toSorted());

      const admin = await createUser(t.prisma, {
        role: 'admin',
        grants: ['charities_manage'],
      });
      await send('post', users, await login(t, admin.username), {
        ...newEmployee(),
        permissions: ALL,
      }).expect(403);
    });

    it('never hands over the accounts or anything of the platform', async () => {
      const { cookie, users, employee, colleague, theirs } =
        await withEmployees();
      for (const permission of [
        'charity.employees.manage',
        'charity.employees.grant',
        'users.reset_password',
        'charities.manage',
        'reports.view_all',
      ])
        await grant(employee.id, cookie, [...ALL, permission]).expect(400);

      await grant(employee.id, cookie, ALL).expect(204);
      await send('get', users, theirs).expect(403);
      await grant(employee.id, theirs, []).expect(403);
      await grant(colleague.id, theirs, ALL).expect(403);
    });

    it('is for owners in their own charity, and the super admin in any', async () => {
      const mine = await withEmployees();
      const other = await withEmployees();
      await grant(other.employee.id, mine.cookie, ALL).expect(404);
      await grant(mine.owner.id, mine.cookie, ALL).expect(403);

      const admin = await createUser(t.prisma, {
        role: 'admin',
        grants: ['charities_manage'],
      });
      const adminCookie = await login(t, admin.username);
      await grant(mine.employee.id, adminCookie, ALL).expect(403);

      const superAdmin = await loginSuperAdmin(t);
      for (const { employee, theirs } of [mine, other]) {
        await grant(employee.id, superAdmin, ALL).expect(204);
        expect(await permissionsOf(theirs)).toEqual(
          expect.arrayContaining(ALL),
        );
      }
      await grant(mine.owner.id, superAdmin, ALL).expect(403);
      await grant(admin.id, superAdmin, ALL).expect(403);
      // Nor the other way round
      await send('put', `/admins/${admin.id}/permissions`, superAdmin, {
        permissions: ALL,
      }).expect(400);
    });
  });
});
