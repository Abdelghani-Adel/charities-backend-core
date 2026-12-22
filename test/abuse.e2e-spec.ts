import { randomInt, randomUUID } from 'node:crypto';
import {
  type TestApp,
  createCharity,
  createTestApp,
  createUser,
  login,
} from './helpers.js';

describe('Abuse reports (e2e)', () => {
  let t: TestApp;
  let owner: string;
  let ownCharity: string;
  let other: string;
  let admin: string;
  let moderator: string;

  beforeAll(async () => {
    t = await createTestApp();
    const signIn = async (opts: Parameters<typeof createUser>[1]) =>
      login(t, (await createUser(t.prisma, opts)).username);
    ownCharity = (await createCharity(t.prisma)).id;
    owner = await signIn({ role: 'charity_owner', charityId: ownCharity });
    other = await signIn({
      role: 'charity_employee',
      charityId: (await createCharity(t.prisma)).id,
    });
    admin = await signIn({ role: 'admin', grants: ['indigents_review'] });
    moderator = await signIn({ role: 'admin', grants: ['abuse_moderate'] });
  });
  afterAll(async () => {
    await t.app.close();
  });

  const get = (path: string, cookie: string) =>
    t.http().get(`/api${path}`).set('Cookie', cookie);
  const post = (path: string, cookie: string, body: object = {}) =>
    t.http().post(`/api${path}`).set('Cookie', cookie).send(body);
  const person = async () =>
    (
      await t.prisma.indigent.create({
        data: {
          nationalId: String(randomInt(1e13, 9e13)),
          fullName: 'سعيد إبراهيم',
          searchName: 'سعيد ابراهيم',
          birthDate: new Date('1978-11-02'),
          gender: 'male',
        },
      })
    ).id;
  const report = (indigentId: string, overrides: object = {}) => ({
    indigentId,
    type: 'selling_aid',
    description: 'باع الكرتونة في نفس اليوم',
    incidentDate: '2026-12-10',
    ...overrides,
  });
  const submit = async (indigentId: string, cookie = owner, over = {}) =>
    (await post('/abuse-reports', cookie, report(indigentId, over)).expect(201))
      .body.id as string;
  const reportsOn = async (indigentId: string, cookie: string, more = '') =>
    (
      await get(
        `/abuse-reports?indigentId=${indigentId}${more}`,
        cookie,
      ).expect(200)
    ).body;
  const flagged = async (id: string, cookie: string) =>
    (await get(`/indigents/${id}`, cookie).expect(200)).body.isFlagged;

  it('stays between the charity and moderators until confirmed, then flags the person', async () => {
    const id = await person();
    const reportId = await submit(id);

    expect(await reportsOn(id, owner)).toMatchObject({
      total: 1,
      items: [{ status: 'pending', submittedBy: 'Test user' }],
    });
    expect((await reportsOn(id, moderator)).total).toBe(1);
    // No trace of it for the others, in the counts either
    for (const cookie of [other, admin])
      for (const more of ['', '&status=pending'])
        expect(await reportsOn(id, cookie, more)).toMatchObject({
          total: 0,
          counts: { pending: 0, confirmed: 0, rejected: 0 },
          items: [],
        });
    expect(await flagged(id, other)).toBe(false);

    await post(`/abuse-reports/${reportId}/confirm`, moderator, {
      note: 'تأكدنا من البائع',
    }).expect(204);
    expect(await flagged(id, other)).toBe(true);
    expect((await reportsOn(id, other)).items).toEqual([
      expect.objectContaining({
        id: reportId,
        status: 'confirmed',
        incidentDate: '2026-12-10',
        description: 'باع الكرتونة في نفس اليوم',
        charity: expect.objectContaining({ id: ownCharity }),
        submittedBy: null,
        reviewNote: null,
      }),
    ]);
    expect((await reportsOn(id, admin)).total).toBe(1);
    expect((await reportsOn(id, owner)).items[0].reviewNote).toBe(
      'تأكدنا من البائع',
    );

    const log = await t.prisma.auditLog.findMany({
      where: { entityId: { in: [reportId, id] } },
      orderBy: { id: 'asc' },
    });
    expect(log.map((entry) => entry.action)).toEqual([
      'abuse_report.submitted',
      'abuse_report.confirmed',
      'indigent.flagged',
    ]);
  });

  it('rejects with a reason, once, and leaves no flag', async () => {
    const id = await person();
    const reportId = await submit(id);
    const decide = (verb: string, body?: object) =>
      post(`/abuse-reports/${reportId}/${verb}`, moderator, body);
    await decide('reject', { note: ' ' }).expect(400);
    await decide('reject', { note: 'الأدلة غير كافية' }).expect(204);
    const again = await decide('confirm').expect(409);
    expect(again.body.details).toEqual({ field: 'request' });

    expect(await flagged(id, owner)).toBe(false);
    expect((await reportsOn(id, other)).total).toBe(0);
    expect((await reportsOn(id, owner)).items[0]).toMatchObject({
      status: 'rejected',
      reviewNote: 'الأدلة غير كافية',
    });
  });

  it('withdraws a report confirmed by mistake, and the flag with the last one', async () => {
    const id = await person();
    const [first, second] = [await submit(id), await submit(id, other)];
    const withdraw = (reportId: string, note = 'تأكيد بالخطأ') =>
      post(`/abuse-reports/${reportId}/withdraw`, moderator, { note });
    await withdraw(first).expect(409); // still pending
    for (const one of [first, second])
      await post(`/abuse-reports/${one}/confirm`, moderator).expect(204);

    await withdraw(first, ' ').expect(400);
    await withdraw(first).expect(204);
    expect(await flagged(id, admin)).toBe(true);
    expect((await reportsOn(id, other)).total).toBe(1);
    await withdraw(second).expect(204);
    expect(await flagged(id, admin)).toBe(false);
    expect((await reportsOn(id, admin)).total).toBe(0);
    expect((await reportsOn(id, owner)).items[0]).toMatchObject({
      status: 'rejected',
      reviewNote: 'تأكيد بالخطأ',
    });
  });

  it('takes the flag off with a reason and keeps the report', async () => {
    const id = await person();
    await post(`/abuse-reports/${await submit(id)}/confirm`, moderator).expect(
      204,
    );
    const clear = (cookie: string, reason = 'التزم لمدة سنة') =>
      post(`/indigents/${id}/clear-flag`, cookie, { reason });
    await clear(owner).expect(403);
    await clear(admin).expect(403);
    await clear(moderator, ' ').expect(400);
    await clear(moderator).expect(204);
    expect(await flagged(id, other)).toBe(false);
    expect((await reportsOn(id, other)).total).toBe(1);
    await clear(moderator).expect(409);
    await post(`/indigents/${randomUUID()}/clear-flag`, moderator, {
      reason: 'x',
    }).expect(404);
    const entry = await t.prisma.auditLog.findFirstOrThrow({
      where: { entityId: id, action: 'indigent.unflagged' },
    });
    expect(entry.after).toEqual({
      isFlagged: false,
      reason: 'التزم لمدة سنة',
    });
  });

  it('takes one pending report per type from a charity, even when sent twice at once', async () => {
    const id = await person();
    const sent = await Promise.all(
      [1, 2].map(() => post('/abuse-reports', owner, report(id))),
    );
    expect(sent.map((res) => res.status)).toEqual(
      expect.arrayContaining([201, 409]),
    );
    await submit(id, owner, { type: 'other', incidentDate: null });
    const theirs = await submit(id, other);

    expect(
      (await get(`/abuse-reports/${theirs}`, moderator).expect(200)).body,
    ).toMatchObject({
      indigent: { id },
      others: { pending: 2, confirmed: 0, rejected: 0 },
    });
  });

  it("lists the charity's own reports, by status and type", async () => {
    const id = await person();
    const theirs = await submit(id, other);
    await post(`/abuse-reports/${theirs}/confirm`, moderator).expect(204);
    await submit(id);
    await submit(id, owner, { type: 'other' });

    const own = await reportsOn(id, owner, '&from=own');
    expect(own.counts).toEqual({ pending: 2, confirmed: 0, rejected: 0 });
    expect((await reportsOn(id, owner)).total).toBe(3);
    const other_ = await reportsOn(id, owner, '&status=pending&type=other');
    expect(other_).toMatchObject({ total: 1, items: [{ type: 'other' }] });
    await get('/abuse-reports?from=own', moderator).expect(403);
  });

  it('refuses bad data, unknown people and the wrong side', async () => {
    const id = await person();
    const send = (over: object, cookie = owner) =>
      post('/abuse-reports', cookie, report(id, over));
    await send({ type: 'gossip' }).expect(400);
    await send({ description: ' ' }).expect(400);
    await send({ incidentDate: '2999-01-01' }).expect(400);
    await send({ indigentId: randomUUID() }).expect(404);
    await send({}, moderator).expect(403);

    const reportId = await submit(id);
    for (const cookie of [owner, other, admin]) {
      await get(`/abuse-reports/${reportId}`, cookie).expect(403);
      await post(`/abuse-reports/${reportId}/confirm`, cookie).expect(403);
      await post(`/abuse-reports/${reportId}/reject`, cookie, {
        note: 'لا',
      }).expect(403);
    }
  });
});
