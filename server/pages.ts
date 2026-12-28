import { handleAlerts } from './router.ts';

interface PagesEnvironment {
  ASSETS: { fetch(request: Request): Promise<Response> };
}
/** The part of the Workers execution context used here. Node callers (build checks) pass none. */
interface PagesContext {
  waitUntil(promise: Promise<unknown>): void;
}

// Only /api/* invokes this Worker in production; Pages serves static files directly.
export default {
  async fetch(request: Request, env: PagesEnvironment, ctx?: PagesContext): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path === '/api/alerts') {
      return handleAlerts(request, ctx);
    }
    if (path.startsWith('/api/'))
      return new Response('Not found', { status: 404, headers: { 'Cache-Control': 'no-store' } });
    return env.ASSETS.fetch(request);
  },
};
