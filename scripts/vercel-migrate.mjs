// Applies new migrations during a production build on Vercel. Preview builds
// have no database of their own, so they skip it.
import { execSync } from 'node:child_process';

if (process.env.VERCEL_ENV === 'production') {
  execSync('prisma migrate deploy', { stdio: 'inherit' });
}
