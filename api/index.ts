import { createApiApp } from '../server/app.js';

// Vercel Serverless Function adapter for all /api/* routes (stateless, keys strictly in Vercel Env Vars)
const app = createApiApp();

export default app;
