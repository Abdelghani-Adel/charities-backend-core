import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
  PASSWORD,
} from './helpers.js';

describe('Authentication (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('answers health without a session', async () => {
    await t.http().get('/api/health').expect(200, { status: 'ok' });
  });

  it('signs in with a case-insensitive username and sets an httpOnly cookie', async () => {
    const user = await createUser(t.prisma, { role: 'admin' });
    const res = await t
      .http()
      .post('/api/auth/login')
      .send({ username: user.username.toUpperCase(), password: PASSWORD })
      .expect(200, { mustChangePassword: false });
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/sid=/);
    expect(cookie).toMatch(/HttpOnly/);
    expect(cookie).toMatch(/SameSite=Lax/);

    const session = await t.prisma.session.findFirstOrThrow({
      where: { userId: user.id },
    });
    expect(cookie).not.toContain(session.tokenHash);
    expect(
      await t.prisma.auditLog.count({
        where: { action: 'auth.login', actorId: user.id },
      }),
    ).toBe(1);
  });

  it('gives the same answer for unknown user, wrong password and deactivated account', async () => {
    const inactive = await createUser(t.prisma, {
      role: 'admin',
      isActive: false,
    });
    const active = await createUser(t.prisma, { role: 'admin' });
    for (const body of [
      { username: 'nobody-here', password: PASSWORD },
      { username: active.username, password: 'wrong-password' },
      { username: inactive.username, password: PASSWORD },
    ]) {
      const res = await t.http().post('/api/auth/login').send(body).expect(401);
      expect(res.body.code).toBe('INVALID_CREDENTIALS');
    }
  });

  it('locks a username after 5 failures, even for the right password', async () => {
    const user = await createUser(t.prisma, { role: 'admin' });
    for (let i = 0; i < 5; i++) {
      await t
        .http()
        .post('/api/auth/login')
        .send({ username: user.username, password: 'nope-nope-nope' })
        .expect(401);
    }
    await t
      .http()
      .post('/api/auth/login')
      .send({ username: user.username, password: PASSWORD })
      .expect(401);
    const locked = await t.prisma.user.findUniqueOrThrow({
      where: { id: user.id },
    });
    expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
  });

  it('refuses users of a suspended charity, and ends their open sessions', async () => {
    const charity = await createCharity(t.prisma);
    const owner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: charity.id,
    });
    const cookie = await login(t, owner.username);
    await t.http().get('/api/auth/me').set('Cookie', cookie).expect(200);

    await t.prisma.charity.update({
      where: { id: charity.id },
      data: { status: 'suspended' },
    });
    await t.http().get('/api/auth/me').set('Cookie', cookie).expect(401);
    const res = await t
      .http()
      .post('/api/auth/login')
      .send({ username: owner.username, password: PASSWORD })
      .expect(403);
    expect(res.body.code).toBe('CHARITY_SUSPENDED');
  });

  it('returns 401 without a session and after logout', async () => {
    await t.http().get('/api/auth/me').expect(401);
    const user = await createUser(t.prisma, { role: 'admin' });
    const cookie = await login(t, user.username);
    await t.http().post('/api/auth/logout').set('Cookie', cookie).expect(204);
    await t.http().get('/api/auth/me').set('Cookie', cookie).expect(401);
  });

  it('rejects an idle session', async () => {
    const user = await createUser(t.prisma, { role: 'admin' });
    const cookie = await login(t, user.username);
    await t.prisma.session.updateMany({
      where: { userId: user.id },
      data: { lastSeenAt: new Date(Date.now() - 61 * 60_000) },
    });
    await t.http().get('/api/auth/me').set('Cookie', cookie).expect(401);
    expect(await t.prisma.session.count({ where: { userId: user.id } })).toBe(
      0,
    );
  });

  it('returns me with effective permissions', async () => {
    const user = await createUser(t.prisma, {
      role: 'admin',
      grants: ['audit_view'],
    });
    const cookie = await login(t, user.username);
    const { body } = await t
      .http()
      .get('/api/auth/me')
      .set('Cookie', cookie)
      .expect(200);
    expect(body).toMatchObject({
      id: user.id,
      role: 'admin',
      charity: null,
      mustChangePassword: false,
    });
    expect(body.permissions).toEqual([
      'audit.view',
      'fundraising.contribute',
      'indigents.search',
    ]);
  });

  describe('password change', () => {
    it('reports the pending change, then ends the other sessions', async () => {
      const user = await createUser(t.prisma, {
        role: 'admin',
        mustChangePassword: true,
        grants: ['audit_view'],
      });
      const other = await login(t, user.username);
      const cookie = await login(t, user.username);

      const me = await t
        .http()
        .get('/api/auth/me')
        .set('Cookie', cookie)
        .expect(200);
      expect(me.body.mustChangePassword).toBe(true);

      const weak = await t
        .http()
        .post('/api/auth/change-password')
        .set('Cookie', cookie)
        .send({ currentPassword: PASSWORD, newPassword: 'short' })
        .expect(400);
      expect(weak.body.code).toBe('WEAK_PASSWORD');

      await t
        .http()
        .post('/api/auth/change-password')
        .set('Cookie', cookie)
        .send({
          currentPassword: PASSWORD,
          newPassword: 'a brand new password',
        })
        .expect(204);

      const after = await t
        .http()
        .get('/api/auth/me')
        .set('Cookie', cookie)
        .expect(200);
      expect(after.body.mustChangePassword).toBe(false);
      await t.http().get('/api/auth/me').set('Cookie', other).expect(401);
      await t
        .http()
        .post('/api/auth/login')
        .send({ username: user.username, password: 'a brand new password' })
        .expect(200);
    });

    it('needs the current password', async () => {
      const user = await createUser(t.prisma, { role: 'admin' });
      const cookie = await login(t, user.username);
      await t
        .http()
        .post('/api/auth/change-password')
        .set('Cookie', cookie)
        .send({
          currentPassword: 'not-my-password',
          newPassword: 'a brand new password',
        })
        .expect(401);
    });
  });

  it('blocks state-changing requests from another origin', async () => {
    const res = await t
      .http()
      .post('/api/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ username: 'x', password: 'y' })
      .expect(403);
    expect(res.body.code).toBe('BAD_ORIGIN');
  });
});
