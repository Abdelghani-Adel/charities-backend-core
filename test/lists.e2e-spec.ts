import { randomInt, randomUUID } from 'node:crypto';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  loginSuperAdmin,
} from './helpers.js';

const newAdmin = (permissions: string[]) => ({
  fullName: 'خالد يوسف',
  phone: '010 1234 5678',
  username: `admin-${randomUUID().slice(0, 12)}`,
  password: 'initial-pass-1',
  permissions,
});

describe('Managed lists and admins (e2e)', () => {
  let t: TestApp;
  let superAdmin: string;
  let manager: string;
  let owner: string;

  beforeAll(async () => {
    t = await createTestApp();
    superAdmin = await loginSuperAdmin(t);
    const admin = await createUser(t.prisma, {
      role: 'admin',
      grants: ['lists_manage', 'charities_manage'],
    });
    manager = await login(t, admin.username);
    const { id: charityId } = await createCharity(t.prisma);
    const user = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId,
    });
    owner = await login(t, user.username);
  });
  afterAll(async () => {
    await t.app.close();
  });

  const call =
    (method: 'get' | 'post' | 'put' | 'patch') =>
    (path: string, cookie: string, body?: object) =>
      t.http()[method](`/api${path}`).set('Cookie', cookie).send(body);
  const get = call('get');
  const post = call('post');
  const put = call('put');
  const patch = call('patch');

  it('offers the starting lists to everyone signed in, counts only to managers', async () => {
    const seen = (await get('/lists', owner).expect(200)).body;
    const names = (list: string) =>
      seen[list].map((i: { nameAr: string }) => i.nameAr);
    expect(names('districts')).toEqual(
      expect.arrayContaining(['السقالة', 'حفر الباطن', 'مبارك 11']),
    );
    expect(names('indigentTypes')).toEqual(
      expect.arrayContaining(['أرامل', 'مطلقات', 'فقراء', 'غارمين']),
    );
    expect(names('aidCategories')).toContain('بطاطين');
    expect(seen.districts[0].uses).toBeUndefined();
    const managed = (await get('/lists', manager)).body;
    expect(managed.districts[0].uses).toEqual({
      indigents: expect.any(Number),
      charities: expect.any(Number),
    });
  });

  it.each([
    ['districts', 'districts', 'district', {}],
    ['indigent-types', 'indigentTypes', 'indigent_type', {}],
    [
      'aid-categories',
      'aidCategories',
      'aid_category',
      { unitType: 'quantity', duplicateWindowDays: 45 },
    ],
  ])(
    'adds, renames and switches off in %s',
    async (path, key, entity, extra) => {
      const tag = randomUUID().slice(0, 8);
      const body = { nameAr: `أحياء ${tag}`, nameEn: '', ...extra };
      const { id } = (await post(`/lists/${path}`, manager, body).expect(201))
        .body;
      // The same name in another spelling
      const again = { ...body, nameAr: `احياء  ${tag}` };
      const taken = await post(`/lists/${path}`, manager, again).expect(409);
      expect(taken.body.details).toEqual({ field: 'listName' });

      const changed = { ...body, nameEn: 'Quarter', isActive: false };
      await put(`/lists/${path}/${id}`, manager, changed).expect(204);
      await put(`/lists/${path}/${id}`, manager, changed).expect(204); // no change, no entry
      const found = (await get('/lists', owner)).body[key].find(
        (i: { id: string }) => i.id === id,
      );
      expect(found).toEqual({ id, ...changed });

      const log = await t.prisma.auditLog.findMany({
        where: { entityId: id },
        orderBy: { id: 'asc' },
      });
      expect(log.map((e) => e.action)).toEqual([
        `${entity}.created`,
        `${entity}.updated`,
      ]);
      expect(log[1].before).toEqual({ nameEn: null, isActive: true });

      await post(`/lists/${path}`, owner, body).expect(403);
      await put(`/lists/${path}/${id}`, owner, body).expect(403);
      await put(`/lists/${path}/${randomUUID()}`, manager, body).expect(404);
    },
  );

  it('does not give a switched-off area to a charity, but keeps it on one that has it', async () => {
    const area = { nameAr: `منطقة ${randomUUID().slice(0, 8)}` };
    const { id } = (await post('/lists/districts', manager, area)).body;
    const [first, second] = [
      await createCharity(t.prisma),
      await createCharity(t.prisma),
    ];
    await patch(`/charities/${first.id}`, manager, {
      districtId: id,
    }).expect(204);
    const off = { ...area, isActive: false };
    await put(`/lists/districts/${id}`, manager, off).expect(204);

    const refused = await patch(`/charities/${second.id}`, manager, {
      districtId: id,
    }).expect(409);
    expect(refused.body.details).toEqual({ field: 'listChoice' });
    await patch(`/charities/${first.id}`, manager, {
      districtId: id,
      address: 'شارع 1',
    }).expect(204);
  });

  it('lets the super admin create admins and change what they may do at once', async () => {
    const body = newAdmin(['lists.manage']);
    const { id } = (await post('/admins', superAdmin, body).expect(201)).body;
    // Newest last, and the shared test database keeps admins of earlier runs
    const { total, pageSize } = (await get('/admins', superAdmin).expect(200))
      .body;
    const lastPage = Math.ceil(total / pageSize);
    const listed = (
      await get(`/admins?page=${lastPage}`, superAdmin).expect(200)
    ).body;
    const row = listed.items.find((a: { id: string }) => a.id === id);
    expect(row).toMatchObject({
      username: body.username,
      permissions: ['lists.manage'],
      mustChangePassword: true,
    });
    expect(row.passwordHash).toBeUndefined();
    await t.prisma.user.update({
      where: { id },
      data: { mustChangePassword: false },
    });
    const cookie = await login(t, body.username, body.password);
    const area = () => ({ nameAr: `حي ${randomUUID()}` });
    await post('/lists/districts', cookie, area()).expect(201);

    await put(`/admins/${id}/permissions`, superAdmin, {
      permissions: ['charities.manage'],
    }).expect(204);
    await post('/lists/districts', cookie, area()).expect(403);
    await get('/charities', cookie).expect(200);

    const last = await t.prisma.auditLog.findFirstOrThrow({
      where: { entityId: id, action: 'user.permissions_changed' },
      orderBy: { id: 'desc' },
    });
    expect([last.before, last.after]).toEqual([
      { permissions: ['lists.manage'] },
      { permissions: ['charities.manage'] },
    ]);
  });

  it('keeps admin accounts to the super admin, and what cannot be granted out of reach', async () => {
    await get('/admins', manager).expect(403);
    await post('/admins', manager, newAdmin([])).expect(403);
    await post('/admins', superAdmin, newAdmin(['admins.manage'])).expect(400);
    const user = await createUser(t.prisma, { role: 'admin' });
    await put(`/admins/${user.id}/permissions`, manager, {
      permissions: ['lists.manage'],
    }).expect(403);
    const { id: charityId } = await createCharity(t.prisma);
    const employee = await createUser(t.prisma, {
      role: 'charity_employee',
      charityId,
    });
    await put(`/admins/${employee.id}/permissions`, superAdmin, {
      permissions: ['lists.manage'],
    }).expect(404);
  });

  it('keeps the unit of a category once aid or a distribution uses it', async () => {
    const { id: charityId } = await createCharity(t.prisma);
    const user = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId,
    });
    const category = async () => {
      const body = {
        nameAr: `فئة ${randomUUID()}`,
        unitType: 'money',
        duplicateWindowDays: 14,
      };
      const res = await post('/lists/aid-categories', manager, body);
      const id = res.body.id as string;
      return {
        id,
        save: (changes: object) =>
          put(`/lists/aid-categories/${id}`, manager, { ...body, ...changes }),
      };
    };
    const quantity = { unitType: 'quantity' };

    const free = await category();
    await free.save(quantity).expect(204);

    const given = await category();
    const person = await t.prisma.indigent.create({
      data: {
        nationalId: String(randomInt(1e13, 9e13)),
        fullName: 'سعيد',
        searchName: 'سعيد',
        birthDate: new Date('1978-11-02'),
        gender: 'male',
      },
    });
    await t.prisma.aid.create({
      data: {
        indigentId: person.id,
        charityId,
        categoryId: given.id,
        amount: 300,
        aidDate: new Date('2026-01-05'),
        recordedById: user.id,
      },
    });
    const planned = await category();
    await t.prisma.distribution.create({
      data: {
        name: 'توزيع',
        date: new Date('2026-01-05'),
        charityId,
        categoryId: planned.id,
        value: 100,
        createdById: user.id,
      },
    });
    for (const used of [given, planned]) {
      const res = await used.save(quantity).expect(409);
      expect(res.body.details).toEqual({ field: 'unitType' });
      // Everything else can still change
      await used.save({ duplicateWindowDays: 60 }).expect(204);
    }
  });
});
