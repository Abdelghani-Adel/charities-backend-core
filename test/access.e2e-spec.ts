import { Controller, Get } from '@nestjs/common';
import { Authenticated, RequirePermission } from '../src/auth/decorators.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

/** Probe routes, mounted only in this test, to exercise the global access guard. */
@Controller('probe')
class ProbeController {
  @RequirePermission('audit.view')
  @Get('audit')
  audit() {
    return { ok: true };
  }

  @RequirePermission('admins.manage')
  @Get('admins')
  admins() {
    return { ok: true };
  }

  @Authenticated()
  @Get('any')
  any() {
    return { ok: true };
  }

  @Get('undecorated')
  undecorated() {
    return { ok: true };
  }
}

describe('Authorization (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp({ controllers: [ProbeController] });
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('allows a permission the admin was granted and refuses one they were not', async () => {
    const admin = await createUser(t.prisma, {
      role: 'admin',
      grants: ['audit_view'],
    });
    const cookie = await login(t, admin.username);
    await t.http().get('/api/probe/audit').set('Cookie', cookie).expect(200);
    const res = await t
      .http()
      .get('/api/probe/admins')
      .set('Cookie', cookie)
      .expect(403);
    expect(res.body.code).toBe('FORBIDDEN');
  });

  it('refuses admin-only routes to charity users', async () => {
    const charity = await createCharity(t.prisma);
    const owner = await createUser(t.prisma, {
      role: 'charity_owner',
      charityId: charity.id,
    });
    const cookie = await login(t, owner.username);
    await t.http().get('/api/probe/audit').set('Cookie', cookie).expect(403);
    await t.http().get('/api/probe/any').set('Cookie', cookie).expect(200);
  });

  it('denies a route with no access decorator, whatever the caller holds', async () => {
    const admin = await createUser(t.prisma, {
      role: 'admin',
      grants: ['audit_view', 'charities_manage'],
    });
    const cookie = await login(t, admin.username);
    await t
      .http()
      .get('/api/probe/undecorated')
      .set('Cookie', cookie)
      .expect(403);
  });

  it('blocks everything but the auth routes while a password change is pending', async () => {
    const admin = await createUser(t.prisma, {
      role: 'admin',
      mustChangePassword: true,
      grants: ['audit_view'],
    });
    const cookie = await login(t, admin.username);
    const res = await t
      .http()
      .get('/api/probe/audit')
      .set('Cookie', cookie)
      .expect(403);
    expect(res.body.code).toBe('PASSWORD_CHANGE_REQUIRED');
    await t.http().get('/api/probe/any').set('Cookie', cookie).expect(403);
    await t.http().get('/api/auth/me').set('Cookie', cookie).expect(200);
  });

  it('picks up a revoked permission on the next request', async () => {
    const admin = await createUser(t.prisma, {
      role: 'admin',
      grants: ['audit_view'],
    });
    const cookie = await login(t, admin.username);
    await t.http().get('/api/probe/audit').set('Cookie', cookie).expect(200);
    await t.prisma.adminPermission.deleteMany({ where: { userId: admin.id } });
    await t.http().get('/api/probe/audit').set('Cookie', cookie).expect(403);
  });
});
