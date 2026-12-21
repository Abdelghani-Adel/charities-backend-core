import { execSync } from 'node:child_process';

/**
 * Brings the test database up to the latest migration before the e2e run.
 * Never wipes it: every test creates its own uniquely named rows, so leftover
 * data from earlier runs does not matter. To start clean, drop and recreate
 * the charities_test database yourself.
 */
export default function setup() {
  const url = process.env.TEST_DATABASE_URL;
  if (!url || !url.includes('_test')) {
    throw new Error(
      `Refusing to migrate a database whose name lacks "_test": ${url}`,
    );
  }
  execSync('pnpm exec prisma migrate deploy', {
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: url },
  });
}
