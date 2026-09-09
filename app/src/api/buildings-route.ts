/**
 * `GET /api/buildings` — the CSV-driven building catalog, as JSON.
 *
 * Registered as a Fastify plugin, mirroring the config-to-browser pattern of
 * `GET /api/theme`. Returns the full ordered building list so the pre-test
 * form can render a required Building dropdown that shows each building's
 * friendly Description while submitting its stable `code`.
 *
 * The catalog is loaded once from the committed CSV at startup and injected
 * here, so the endpoint is a trivial read with no per-request I/O. Editing the
 * CSV (and restarting) changes what this endpoint returns — no code change.
 *
 * The response is cached at the client for a short time; the list changes only
 * when the operator edits the CSV and redeploys/restarts, so a brief cache is
 * safe and avoids refetching the (few hundred row) list on every page load.
 */
import type { FastifyInstance, FastifyPluginAsync } from 'fastify';
import type { Building } from '../types.js';
import type { BuildingCatalog } from '../buildings/catalog.js';

/** Options for the buildings-route plugin. */
export interface BuildingsRouteOptions {
  /** The in-memory catalog loaded from the CSV at startup. */
  catalog: BuildingCatalog;
}

/** The JSON shape returned by `GET /api/buildings`. */
export interface BuildingsResponse {
  buildings: Building[];
}

/**
 * Fastify plugin registering `GET /api/buildings`.
 *
 * Returns `{ buildings: Building[] }` in CSV order. A short `cache-control`
 * allows the browser to reuse the list across navigations without hammering
 * the endpoint, while still picking up an edited CSV after the cache expires.
 */
export const buildingsRoutePlugin: FastifyPluginAsync<BuildingsRouteOptions> = async (
  app: FastifyInstance,
  opts: BuildingsRouteOptions,
) => {
  const { catalog } = opts;

  app.get('/api/buildings', async (_request, reply) => {
    reply.header('cache-control', 'public, max-age=300');
    const body: BuildingsResponse = { buildings: catalog.list() as Building[] };
    return body;
  });
};

export default buildingsRoutePlugin;
