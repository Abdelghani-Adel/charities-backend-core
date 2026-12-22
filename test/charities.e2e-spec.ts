import { randomUUID } from 'node:crypto';
import {
  PASSWORD,
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  startingChoices,
} from './helpers.js';

let districtId: string;

const newCharity = () => ({
  nameAr: 'جمعية الرحمة',
  nameEn: '',
  licenseNumber: `L-${randomUUID()}`,
  phone: '٠٦٥ ٣٤٤ ١١٢٢',
  email: 'info@example.org',
  districtId,
  owner: {
    fullName: 'إيمان عادل',
    phone: '010 9999 4444',
    username: `Owner-${randomUUID().slice(0, 12)}`,
    password: 'initial-pass-1',
  },
});

describe('Charities and their users (e2e)', () => {
  let t: TestApp;
  let admin: string;

  beforeAll(async () => {
    t = await createTestApp();
    const user = await createUser(t.prisma, {
      role: 'admin',
      grants: ['charities_manage', 'users_reset_password'],
    });
    admin = await login(t, user.username);
    ({ districtId } = await startingChoices(t.prisma));
  });
  afterAll(async () => {
    await t.app.close();
  });

  const post = (path: string, body: object = {}, cookie = admin) =>
    t.http().post(`/api${path}`).set('Cookie', cookie).send(body);
  const get = (path: string, cookie = admin) =>
    t.http().get(`/api${path}`).set('Cookie', cookie);
  const actionsOn = async (entityId: string) =>
    (
      await t.prisma.auditLog.findMany({
        where: { entityId },
        orderBy: { createdAt: 'asc' },
      })
    ).map((e) => e.action);

  async function charityWithOwner() {
    const charity = await createCharity(t.prisma);
    const owner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: charity.id,
    });
    return { charity, owner };
  }

  it('registers a charity whose owner must change the first password', async () => {
    const body = newCharity();
    const { id } = (await post('/charities', body).expect(201)).body;

    const charity = (await get(`/charities/${id}`).expect(200)).body;
    expect(charity).toMatchObject({
      nameEn: null,
      phone: '065 344 1122',
      district: { id: districtId, nameAr: 'الدهار' },
      status: 'active',
    });
    const users = (await get(`/charities/${id}/users`).expect(200)).body.items;
    expect(users).toEqual([
      expect.objectContaining({
        username: body.owner.username.toLowerCase(),
        role: 'charity_owner',
        mustChangePassword: true,
      }),
    ]);
    expect(users[0].passwordHash).toBeUndefined();
    const search = (q: string) =>
      get(`/charities?q=${encodeURIComponent(q)}`).expect(200);
    const listed = (await search(body.licenseNumber)).body;
    expect(listed).toMatchObject({
      total: 1,
      items: [{ id, ownerName: 'إيمان عادل', userCount: 1 }],
    });
    const options = (await get('/charities/options').expect(200)).body;
    expect(options.map((c: { id: string }) => c.id)).toContain(id);

    const signedIn = await t
      .http()
      .post('/api/auth/login')
      .send({ username: body.owner.username, password: body.owner.password })
      .expect(200);
    expect(signedIn.body.mustChangePassword).toBe(true);

    expect(await actionsOn(id)).toEqual(['charity.created']);
    const entry = await t.prisma.auditLog.findFirstOrThrow({
      where: { entityId: users[0].id, action: 'user.created' },
    });
    expect(JSON.stringify(entry.after)).not.toContain(body.owner.password);
  });

  it('pages the list, and finds a name whichever way it is spelled', async () => {
    const tag = randomUUID().slice(0, 8);
    await t.prisma.charity.createMany({
      data: Array.from({ length: 26 }, (_, i) => ({
        nameAr: `جمعية الأمل ${tag} ${i}`,
        licenseNumber: `${tag}-${i}`,
      })),
    });
    const q = encodeURIComponent(`الامل ${tag}`);
    const pages = await Promise.all(
      [1, 2, 3].map((page) =>
        get(`/charities?q=${q}&page=${page}`).expect(200),
      ),
    );
    expect(pages.map((p) => p.body.items.length)).toEqual([25, 1, 0]);
    expect(pages[0].body.total).toBe(26);
    const ids = pages.flatMap((p) => p.body.items).map((c) => c.id);
    expect(new Set(ids).size).toBe(26);
    await get('/charities?page=0').expect(400);
  });

  it('refuses a taken license number or username, and leaves nothing behind', async () => {
    const first = newCharity();
    await post('/charities', first).expect(201);

    const sameLicense = await post('/charities', {
      ...newCharity(),
      licenseNumber: first.licenseNumber,
    }).expect(409);
    expect(sameLicense.body.details).toEqual({ field: 'licenseNumber' });

    const second = { ...newCharity(), owner: first.owner };
    const sameUsername = await post('/charities', second).expect(409);
    expect(sameUsername.body.details).toEqual({ field: 'username' });
    expect(
      await t.prisma.charity.count({
        where: { licenseNumber: second.licenseNumber },
      }),
    ).toBe(0);
  });

  it('refuses a weak first password and invalid fields', async () => {
    const weak = newCharity();
    weak.owner.password = 'short';
    expect((await post('/charities', weak).expect(400)).body.code).toBe(
      'WEAK_PASSWORD',
    );
    const invalid = { ...newCharity(), nameAr: ' ', phone: 'abc' };
    const res = await post('/charities', invalid).expect(400);
    expect(res.body.details.map((d: { path: string }) => d.path)).toEqual([
      'nameAr',
      'phone',
    ]);
    await get('/charities/not-an-id').expect(400);
    await get(`/charities/${randomUUID()}`).expect(404);
  });

  it('edits only what changed and audits before and after', async () => {
    const { charity } = await charityWithOwner();
    const patch = (body: object) =>
      t
        .http()
        .patch(`/api/charities/${charity.id}`)
        .set('Cookie', admin)
        .send(body)
        .expect(204);
    await patch({ nameAr: charity.nameAr, districtId });
    await patch({ districtId }); // no change, no entry
    await patch({ address: 'شارع النصر' });
    const entries = await t.prisma.auditLog.findMany({
      where: { entityId: charity.id, action: 'charity.updated' },
      orderBy: { createdAt: 'asc' },
    });
    expect(entries.map((e) => [e.before, e.after])).toEqual([
      [{ districtId: null }, { districtId }],
      [{ address: null }, { address: 'شارع النصر' }],
    ]);
  });

  it('signs a charity out when suspended and lets it back when activated', async () => {
    const { charity, owner } = await charityWithOwner();
    const cookie = await login(t, owner.username);

    await post(`/charities/${charity.id}/suspend`).expect(204);
    await post(`/charities/${charity.id}/suspend`).expect(204);
    await get('/auth/me', cookie).expect(401);
    const refused = await t
      .http()
      .post('/api/auth/login')
      .send({ username: owner.username, password: PASSWORD })
      .expect(403);
    expect(refused.body.code).toBe('CHARITY_SUSPENDED');

    await post(`/charities/${charity.id}/activate`).expect(204);
    await login(t, owner.username);
    expect(await actionsOn(charity.id)).toEqual([
      'charity.suspended',
      'charity.activated',
    ]);
    await post(`/charities/${randomUUID()}/suspend`).expect(404);
  });

  it('resets a password: old sessions end and the new one is temporary', async () => {
    const { owner } = await charityWithOwner();
    const cookie = await login(t, owner.username);
    await post(`/users/${owner.id}/reset-password`, {
      newPassword: 'another-pass-2',
    }).expect(204);
    await get('/auth/me', cookie).expect(401);
    const fresh = await login(t, owner.username, 'another-pass-2');
    const me = await get('/auth/me', fresh).expect(200);
    expect(me.body.mustChangePassword).toBe(true);
    expect(await actionsOn(owner.id)).toContain('user.password_reset');
  });

  it('deactivates and reactivates a user', async () => {
    const { owner } = await charityWithOwner();
    const cookie = await login(t, owner.username);
    await post(`/users/${owner.id}/deactivate`).expect(204);
    await get('/auth/me', cookie).expect(401);
    await post(`/users/${owner.id}/activate`).expect(204);
    await login(t, owner.username);
  });

  it('keeps everyone else out', async () => {
    const mine = await charityWithOwner();
    const other = await charityWithOwner();
    const ownerCookie = await login(t, mine.owner.username);
    await get('/charities', ownerCookie).expect(403);
    await post('/charities', newCharity(), ownerCookie).expect(403);
    // Another charity's user looks like it does not exist
    await post(
      `/users/${other.owner.id}/reset-password`,
      { newPassword: 'another-pass-2' },
      ownerCookie,
    ).expect(404);
    await post(`/users/${other.owner.id}/deactivate`, {}, ownerCookie).expect(
      404,
    );

    const plain = await createUser(t.prisma, { role: 'admin' });
    const plainCookie = await login(t, plain.username);
    await get('/charities', plainCookie).expect(403);
    await post(`/users/${mine.owner.id}/deactivate`, {}, plainCookie).expect(
      403,
    );
    // An admin with every charity permission still cannot touch another admin
    await post(`/users/${plain.id}/reset-password`, {
      newPassword: 'another-pass-2',
    }).expect(403);
    await post(`/users/${plain.id}/deactivate`).expect(403);
  });
});
