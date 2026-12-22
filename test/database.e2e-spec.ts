import { randomUUID } from 'node:crypto';
import { type TestApp, createTestApp } from './helpers.js';

describe('Database (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(async () => {
    await t.app.close();
  });

  it('stores the real moment, whatever the time zone of the database server', async () => {
    const { id } = await t.prisma.charity.create({
      data: { nameAr: 'جمعية الوقت', licenseNumber: `T-${randomUUID()}` },
    });
    // Compared inside PostgreSQL, since reading back would hide a shifted value
    const [{ drift }] = await t.prisma.$queryRaw<{ drift: number }[]>`
      SELECT abs(extract(epoch FROM now() - created_at))::float8 AS drift
      FROM charities WHERE id = ${id}::uuid`;
    expect(drift).toBeLessThan(60);
  });
});
