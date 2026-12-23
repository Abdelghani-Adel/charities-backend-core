// Vercel's entry point. It runs what `nest build` made, so decorators and ESM
// behave exactly as they do locally.
import { createHandler } from '../dist/vercel/index.js';

export default await createHandler();
