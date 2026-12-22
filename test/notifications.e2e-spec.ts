import { randomInt } from 'node:crypto';
import { today } from '../src/common/fields.js';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

describe('Notifications (e2e)', () => {
  let t: TestApp;
  let charityId: string;
  let helperId: string;
  /** One charity with an owner and two employees; one that helps the person; one that does not */
  const users: Record<
    'owner' | 'sender' | 'colleague' | 'helper' | 'stranger' | 'admin',
    { id: string; cookie: string }
  > = {} as never;
  let indigentId: string;

  beforeEach(async () => {
    charityId = (await createCharity(t.prisma)).id;
    helperId = (await createCharity(t.prisma)).id;
    const strangerId = (await createCharity(t.prisma)).id;
    const add = async (
      name: keyof typeof users,
      opts: Parameters<typeof createUser>[1],
    ) => {
      const { id, username } = await createUser(t.prisma, opts);
      users[name] = { id, cookie: await login(t, username) };
    };
    await add('owner', { role: 'charity_owner', charityId });
    await add('sender', { role: 'charity_employee', charityId });
    await add('colleague', { role: 'charity_employee', charityId });
    await add('helper', { role: 'charity_employee', charityId: helperId });
    await add('stranger', { role: 'charity_owner', charityId: strangerId });
    await add('admin', {
      role: 'admin',
      grants: ['indigents_review', 'abuse_moderate'],
    });
    indigentId = (
      await t.prisma.indigent.create({
        data: {
          nationalId: String(randomInt(1e13, 9e13)),
          fullName: 'محمد عبد الله',
          searchName: 'محمد عبد الله',
          birthDate: new Date('1985-03-12'),
          gender: 'male',
        },
      })
    ).id;
  });
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  type Name = keyof typeof users;
  const get = async (path: string, who: Name) =>
    (
      await t
        .http()
        .get(`/api${path}`)
        .set('Cookie', users[who].cookie)
        .expect(200)
    ).body;
  const post = async (
    path: string,
    who: Name,
    body: object = {},
    status = 204,
  ) =>
    (
      await t
        .http()
        .post(`/api${path}`)
        .set('Cookie', users[who].cookie)
        .send(body)
        .expect(status)
    ).body;
  const count = async (who: Name): Promise<number> =>
    (await get('/notifications/unread-count', who)).count;
  /** How many each user has not read, in the order of the names above */
  const counts = () =>
    Promise.all(
      (['owner', 'sender', 'colleague', 'helper', 'stranger'] as const).map(
        count,
      ),
    );
  const latest = async (who: Name) =>
    (await get('/notifications', who)).items[0];

  const editRequest = () =>
    t.prisma.indigentRequest.create({
      data: {
        type: 'edit',
        indigentId,
        charityId,
        submittedById: users.sender.id,
        payload: {
          before: { phone: null },
          after: { phone: '01012345678' },
        },
      },
    });
  const abuseReport = () =>
    t.prisma.abuseReport.create({
      data: {
        indigentId,
        charityId,
        submittedById: users.sender.id,
        type: 'other',
        description: 'وصف',
      },
    });
  const aid = async (over: object = {}) => {
    const category = await t.prisma.aidCategory.findFirstOrThrow({
      where: { unitType: 'money' },
    });
    await t.prisma.aid.create({
      data: {
        indigentId,
        charityId: helperId,
        recordedById: users.helper.id,
        categoryId: category.id,
        amount: 100,
        aidDate: new Date(today()),
        visibility: 'private',
        ...over,
      },
    });
  };

  it('tells the sender and the owners what was decided on a request', async () => {
    const { id } = await editRequest();
    await post(`/indigent-requests/${id}/request-changes`, 'admin', {
      note: 'أي هاتف؟',
    });
    expect(await counts()).toEqual([1, 1, 0, 0, 0]);
    expect(await latest('sender')).toMatchObject({
      type: 'request_returned',
      entityId: id,
      isRead: false,
      subject: {
        name: 'محمد عبد الله',
        requestType: 'edit',
        note: 'أي هاتف؟',
      },
    });

    // The note of a later decision is not shown with the earlier one
    await t.prisma.indigentRequest.update({
      where: { id },
      data: { status: 'pending' },
    });
    await post(`/indigent-requests/${id}/reject`, 'admin', { note: 'مكرر' });
    const { items } = await get('/notifications', 'owner');
    expect(
      items.map((one: { type: string; subject: { note: string } }) => [
        one.type,
        one.subject.note,
      ]),
    ).toEqual([
      ['request_rejected', 'مكرر'],
      ['request_returned', null],
    ]);
  });

  it('warns charities that help the person of a confirmed report, and takes it back', async () => {
    await aid();
    const { id } = await abuseReport();
    await post(`/abuse-reports/${id}/confirm`, 'admin', { note: 'تم التحقق' });
    expect(await counts()).toEqual([1, 1, 0, 1, 0]);
    expect((await latest('sender')).subject).toMatchObject({
      own: true,
      note: 'تم التحقق',
    });
    // The reviewer's note is for the charity that reported
    expect((await latest('helper')).subject).toMatchObject({
      own: false,
      note: null,
      indigentId,
    });

    await post(`/abuse-reports/${id}/withdraw`, 'admin', { note: 'خطأ' });
    expect(await counts()).toEqual([1, 1, 0, 0, 0]);
    expect((await latest('sender')).type).toBe('report_withdrawn');
  });

  it('does not count cancelled aid as help', async () => {
    await aid({ status: 'cancelled' });
    const { id } = await abuseReport();
    await post(`/abuse-reports/${id}/confirm`, 'admin', {});
    expect(await count('helper')).toBe(0);
  });

  it('announces a case to other charities, and to its owners once funded', async () => {
    const { id } = await post(
      '/fundraising',
      'owner',
      {
        indigentId,
        title: 'عملية قلب',
        caseType: 'medical',
        targetAmount: 100,
        deadline: null,
        description: 'حسب التقرير',
      },
      201,
    );
    expect(await counts()).toEqual([0, 0, 0, 1, 1]);
    expect((await latest('admin')).type).toBe('case_opened');
    expect(await latest('helper')).toMatchObject({
      type: 'case_opened',
      subject: { name: 'عملية قلب', charity: { nameAr: 'جمعية اختبار' } },
    });
    const give = (amount: number) =>
      post(
        `/fundraising/${id}/contributions`,
        'helper',
        { source: 'charity', amount, contributionDate: today() },
        201,
      );
    await give(60);
    expect(await count('owner')).toBe(0);
    await give(40);
    await give(10);
    expect(await count('owner')).toBe(1);
    for (const who of ['owner', 'admin'] as const)
      expect((await latest(who)).type).toBe('case_funded');
  });

  it('leaves out deactivated users', async () => {
    await t.prisma.user.update({
      where: { id: users.owner.id },
      data: { isActive: false },
    });
    const { id } = await editRequest();
    await post(`/indigent-requests/${id}/reject`, 'admin', { note: 'لا' });
    expect(
      await t.prisma.notification.count({ where: { userId: users.owner.id } }),
    ).toBe(0);
  });

  it('marks one or all as read, for their own reader only', async () => {
    for (let i = 0; i < 2; i++) {
      const { id } = await editRequest();
      await post(`/indigent-requests/${id}/reject`, 'admin', { note: 'لا' });
    }
    const { id } = await latest('owner');
    await post(`/notifications/${id}/read`, 'sender', {}, 404);
    await post(`/notifications/${id}/read`, 'owner');
    expect(await get('/notifications?status=unread', 'owner')).toMatchObject({
      total: 1,
      pageSize: 25,
      counts: { unread: 1, read: 1 },
    });
    expect((await get('/notifications?status=read', 'owner')).items).toEqual([
      expect.objectContaining({ id, isRead: true }),
    ]);
    await post('/notifications/read-all', 'owner');
    expect(await counts()).toEqual([0, 2, 0, 0, 0]);
  });

  it('tells admins who can decide of new work, until one of them does', async () => {
    const second = await createUser(t.prisma, {
      role: 'admin',
      grants: ['indigents_review'],
    });
    const plain = await createUser(t.prisma, { role: 'admin' });
    const unread = (userId: string) =>
      t.prisma.notification.count({ where: { userId, isRead: false } });
    const both = () => Promise.all([users.admin.id, second.id].map(unread));

    const { id } = await post(
      '/indigent-requests/edit',
      'sender',
      { indigentId, changes: { address: 'شارع النصر' }, reason: 'انتقل' },
      201,
    );
    expect(await both()).toEqual([1, 1]);
    expect(await latest('admin')).toMatchObject({
      type: 'request_submitted',
      entityId: id,
      subject: { name: 'محمد عبد الله', charity: { nameAr: 'جمعية اختبار' } },
    });
    await post(`/indigent-requests/${id}/reject`, 'admin', { note: 'لا' });
    expect(await both()).toEqual([0, 0]);

    await post(
      '/abuse-reports',
      'sender',
      { indigentId, type: 'other', description: 'وصف', incidentDate: null },
      201,
    );
    expect(await both()).toEqual([1, 0]);
    expect((await latest('admin')).type).toBe('report_submitted');
    expect(await unread(plain.id)).toBe(0);
  });

  it('keeps requests about private aid from reviewers who may not know of it', async () => {
    const all = await createUser(t.prisma, {
      role: 'admin',
      grants: ['indigents_review', 'reports_view_all'],
    });
    await aid({
      charityId,
      recordedById: users.sender.id,
      createdAt: new Date('2026-01-01'),
    });
    const { id: aidId } = await t.prisma.aid.findFirstOrThrow({
      where: { indigentId },
    });
    await post(
      '/indigent-requests/aid',
      'sender',
      { aidId, type: 'aid_cancel', reason: 'خطأ' },
      201,
    );
    expect(await count('admin')).toBe(0);
    expect(
      await t.prisma.notification.count({ where: { userId: all.id } }),
    ).toBe(1);
  });

  it('hides the subject once an admin loses the permission', async () => {
    await post(
      '/indigent-requests/edit',
      'sender',
      { indigentId, changes: { address: 'شارع النصر' }, reason: 'انتقل' },
      201,
    );
    await t.prisma.adminPermission.deleteMany({
      where: { userId: users.admin.id },
    });
    expect((await latest('admin')).subject).toBeNull();
  });

  it('does not keep an idle session alive by counting', async () => {
    const where = { userId: users.owner.id };
    const lastSeenAt = new Date(Date.now() - 30 * 60_000);
    await t.prisma.session.updateMany({ where, data: { lastSeenAt } });
    await count('owner');
    const seen = async () =>
      (await t.prisma.session.findFirstOrThrow({ where })).lastSeenAt;
    expect(await seen()).toEqual(lastSeenAt);
    await get('/notifications', 'owner');
    expect((await seen()).getTime()).toBeGreaterThan(lastSeenAt.getTime());
  });
});
