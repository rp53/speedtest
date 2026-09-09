/**
 * Fastify application factory.
 *
 * This is the server bootstrap that later tasks extend: env validation and
 * fail-fast startup (Task 2), the DB pool and connect check (Task 3), the
 * auth/results/trend/agent/theme routes (Tasks 8-16), and graceful shutdown
 * (Task 18) are all wired onto the instance returned here.
 *
 * Keeping construction in a factory (rather than at import time) lets tests
 * build an isolated instance without binding a port.
 */
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import { randomBytes } from 'node:crypto';
import {
  isEntraConfigPresent,
  resolveEntraConfig,
  loginRoutePlugin,
  callbackRoutePlugin,
  InMemoryPkceStateStore,
  type EntraEnv,
} from './auth/index.js';
import type { PkceStateStore, SessionStore, TokenExchange } from './auth/index.js';
import {
  createTestResultsRepository,
  type QueryablePool as ResultsQueryablePool,
  type TestResultsRepository,
} from './db/testResults.js';
import {
  resultsRoutePlugin,
  trendsRoutePlugin,
  agentTelemetryRoutePlugin,
  agentDownloadRoutePlugin,
  buildingsRoutePlugin,
  type TrendRepository,
  type AgentTelemetryRepository,
} from './api/index.js';
import {
  loadBuildingCatalog,
  type BuildingCatalog,
} from './buildings/catalog.js';
import { themeRoutes } from './theme/index.js';
import fastifyStatic from '@fastify/static';
import fastifyHttpProxy from '@fastify/http-proxy';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

export interface BuildAppOptions {
  /** Enable Fastify's request logger. Defaults to false for quiet tests. */
  logger?: boolean;
  /**
   * Maximum accepted request body size in bytes. Defaults to 32 KiB — far
   * smaller than Fastify's 1 MiB default, since every accepted body is a small
   * JSON object. Injectable so a test can assert the limit is enforced.
   */
  bodyLimit?: number;
  /**
   * Environment map used to resolve route configuration (e.g. Entra OIDC).
   * Defaults to `process.env`. Injectable so tests can build an instance with a
   * specific configuration without mutating the process environment.
   */
  env?: EnvLike;
  /**
   * Secret used to sign the CSRF `state` token for the login flow (Req 5.1).
   * Defaults to `env.SESSION_SECRET`, or an ephemeral per-process secret when
   * unset. Held server-side, never sent to the client.
   */
  stateSecret?: string;
  /**
   * Server-side store for pending PKCE verifier + state. Injectable so the
   * login and callback routes (and tests) can share one instance.
   */
  pkceStateStore?: PkceStateStore;
  /**
   * Server-side session store shared by the callback/logout routes (Task 8.2)
   * and later routes that resolve the current user (Task 9.1). Injectable so
   * tests can assert session state.
   */
  sessionStore?: SessionStore;
  /**
   * Token-exchange seam used by the callback route (Task 8.2). Defaults to a
   * `fetch`-based exchange bound to the resolved Entra config. Injectable so
   * tests exercise the callback without live network I/O.
   */
  tokenExchange?: TokenExchange;
  /**
   * Whether the session cookie is marked `Secure`. Defaults to `true` (Req 5.3);
   * tests injecting over plain HTTP may set `false`.
   */
  secureCookie?: boolean;
  /**
   * Parameterized query pool for the Results_Database (Task 3.2/3.3). When
   * supplied (and no explicit `resultsRepository` is given), the results route
   * (Task 9.1) is registered with a repository built from this pool. In
   * production `server.ts` passes the TLS pool from `createPool`.
   */
  pool?: ResultsQueryablePool;
  /**
   * A ready-made {@link TestResultsRepository} for the results route. Takes
   * precedence over `pool`. Injectable so tests can register `POST /api/results`
   * with a fake repository without a database.
   */
  resultsRepository?: TestResultsRepository;
  /**
   * A repository exposing the trend aggregation for the `GET /api/trends` route
   * (Task 10.2). Takes precedence over the repository derived from
   * `resultsRepository`/`pool`. Injectable so tests can register the trends
   * route with a fake aggregation without a database.
   */
  trendsRepository?: TrendRepository;
  /**
   * Clock seam supplying "now" for the trend 30-day default window (Req 4.4).
   * Injectable so tests can pin the reference instant. Defaults to `Date.now`.
   */
  now?: () => Date;
  /**
   * A repository exposing `updateAgentTelemetry` for the `POST
   * /api/agent/telemetry` route (Task 16.1). Takes precedence over the
   * repository derived from `resultsRepository`/`pool`. Injectable so tests can
   * register the agent-intake route with a fake without a database.
   */
  agentTelemetryRepository?: AgentTelemetryRepository;
  /**
   * Absolute path to the built Telemetry_Agent script served by the
   * `GET /agent/download` route (Task 16.4). Defaults to `dist/agent/cli.js`
   * resolved relative to the compiled route module. Injectable so tests can
   * serve a fixture without a prior `tsc` build.
   */
  agentScriptPath?: string;
  /**
   * Absolute path to the directory of browser assets served at `/public/`
   * (the LibreSpeed engine + UI modules + CSS). Defaults to `../public`
   * resolved relative to the compiled module.
   */
  publicDir?: string;
  /**
   * A ready-made building {@link BuildingCatalog} for the `GET /api/buildings`
   * route and server-side building resolution on `POST /api/results`. Takes
   * precedence over `buildingsCsvPath`. Injectable so tests can supply a small
   * fixed catalog without reading a file.
   */
  buildingCatalog?: BuildingCatalog;
  /**
   * Absolute path to the buildings CSV loaded into a catalog at startup.
   * Defaults to `../public/data/buildings.csv` resolved relative to the
   * compiled module. Ignored when `buildingCatalog` is supplied.
   */
  buildingsCsvPath?: string;
  /**
   * Absolute path to the directory of branding assets served at `/assets/`
   * (e.g. the ITAC logo referenced by the default theme's `logoUrl`).
   * Defaults to `../public/assets` resolved relative to the compiled module.
   */
  assetsDir?: string;
  /**
   * Base URL of the measurement backend the browser's engine talks to.
   * The app proxies `/backend/*` to this upstream so the browser stays
   * same-origin (no CORS). Defaults to `env.MEASUREMENT_UPSTREAM` or
   * `http://measurement` (the compose service name). When empty, the
   * `/backend` proxy is not registered.
   */
  measurementUpstream?: string;
}

/** The environment slice `buildApp` reads. Modeled after `process.env`. */
export type EnvLike = EntraEnv & Record<string, string | undefined>;

/**
 * Build a Fastify instance with the baseline plugins registered.
 *
 * A liveness probe is always wired. The Entra login route (`GET /auth/login`)
 * is registered only when the Entra configuration is present in the supplied
 * environment (Task 8.1 guard), so an unconfigured instance still builds.
 * Subsequent tasks register their plugins/routes against this instance.
 */
export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    // Cap request bodies well below Fastify's 1 MiB default. A results/telemetry
    // submission is a small JSON object (a few hundred bytes); 32 KiB leaves
    // generous headroom while denying an attacker the ability to POST large
    // payloads into the free-text columns or to flood memory (defense in depth
    // alongside the per-field length caps in the route validators).
    bodyLimit: options.bodyLimit ?? 32 * 1024,
  });

  const env: EnvLike = options.env ?? (process.env as EnvLike);

  // Baseline liveness probe. Other tasks add real routes and plugins.
  app.get('/healthz', async () => ({ status: 'ok' }));

  // Runtime theming (Task 12.3): GET / serves the themed HTML shell and
  // GET /api/theme returns the resolved tokens. Branding is resolved per
  // request from `env`, so this is always registered (no DB/auth needed).
  await app.register(themeRoutes);

  // Serve the browser assets (engine + UI modules + CSS) at /public/* so
  // the themed shell can load them. The shell references /public/app/*.js,
  // /public/app/*.css, and /public/engine/*.js.
  const here = dirname(fileURLToPath(import.meta.url));
  const publicDir = options.publicDir ?? resolve(here, '../public');
  await app.register(fastifyStatic, {
    root: publicDir,
    prefix: '/public/',
  });

  // Building catalog (CSV-driven): load once from the committed CSV and serve
  // it at `GET /api/buildings` so the pre-test form can render the required
  // Building dropdown. The same catalog resolves a submitted building `code`
  // into its details server-side on `POST /api/results`. Editing the CSV (and
  // restarting) changes the catalog with no code change.
  const buildingCatalog =
    options.buildingCatalog ??
    loadBuildingCatalog(
      options.buildingsCsvPath ?? resolve(publicDir, 'data/buildings.csv'),
    );
  await app.register(buildingsRoutePlugin, { catalog: buildingCatalog });

  // Serve branding assets (e.g. the ITAC logo) at /assets/* so the themed
  // shell's logo `src` (the default theme's logoUrl is /assets/itac-logo.png)
  // resolves. This is a SECOND @fastify/static registration, so it must set
  // `decorateReply: false` — the first registration already decorated
  // `reply.sendFile`, and decorating twice throws.
  const assetsDir = options.assetsDir ?? resolve(here, '../public/assets');
  await app.register(fastifyStatic, {
    root: assetsDir,
    prefix: '/assets/',
    decorateReply: false,
  });

  // Proxy /backend/* to the measurement backend so the browser's engine
  // reaches garbage.php/empty.php/getIP.php same-origin (no CORS). The
  // upstream is env-configurable and defaults to the compose service name.
  const measurementUpstream =
    options.measurementUpstream ??
    env.MEASUREMENT_UPSTREAM ??
    'http://measurement';
  if (measurementUpstream) {
    await app.register(fastifyHttpProxy, {
      upstream: measurementUpstream,
      prefix: '/backend',
      rewritePrefix: '/backend',
      http2: false,
    });
  }

  // Entra OIDC login/callback/logout (Tasks 8.1, 8.2) — registered only when
  // the Entra configuration is present, so the app still builds without it.
  if (isEntraConfigPresent(env)) {
    const config = resolveEntraConfig(env);
    const stateSecret =
      options.stateSecret ?? env.SESSION_SECRET ?? randomBytes(32).toString('base64url');

    // Cookie support underpins the server-side session cookie (Req 5.3).
    await app.register(fastifyCookie);

    // A shared, single-use PKCE/state store used by both the login route (which
    // saves entries) and the callback route (which consumes them).
    const pkceStateStore = options.pkceStateStore ?? new InMemoryPkceStateStore();

    await app.register(loginRoutePlugin, {
      config,
      stateSecret,
      store: pkceStateStore,
    });
    await app.register(callbackRoutePlugin, {
      config,
      stateSecret,
      store: pkceStateStore,
      sessionStore: options.sessionStore,
      tokenExchange: options.tokenExchange,
      secureCookie: options.secureCookie,
    });
  }

  // Results Submission API (Task 9.1) — registered when a results repository is
  // available: either a ready-made repository (tests) or one built from an
  // injected pool (production). The route resolves the authenticated user from
  // the shared `app.sessionStore` decorated by the callback plugin; when only a
  // sessionStore (not Entra) is injected, cookie support is registered here so
  // the route can read the session cookie.
  const resultsRepository =
    options.resultsRepository ??
    (options.pool ? createTestResultsRepository(options.pool) : undefined);
  if (resultsRepository) {
    if (!app.hasDecorator('sessionStore') && options.sessionStore) {
      app.decorate('sessionStore', options.sessionStore);
    }
    // Ensure cookie parsing is available for readSession when the Entra block
    // did not register it (e.g. tests injecting only a sessionStore + repo).
    if (!app.hasDecorator('parseCookie')) {
      await app.register(fastifyCookie);
    }
    await app.register(resultsRoutePlugin, {
      repository: resultsRepository,
      catalog: buildingCatalog,
      sessionStore: options.sessionStore,
      env,
    });
  }

  // Trend / Reporting API (Task 10.2) — `GET /api/trends`. Registered when a
  // trend-capable repository is available: an explicit `trendsRepository`
  // (tests) or the results repository (which also exposes `trendByBuilding`),
  // built from a ready-made repo or the injected pool (production).
  const trendsRepository: TrendRepository | undefined =
    options.trendsRepository ?? resultsRepository;
  if (trendsRepository) {
    await app.register(trendsRoutePlugin, {
      repository: trendsRepository,
      now: options.now,
    });
  }

  // Agent Intake API (Task 16.1) — `POST /api/agent/telemetry`. Registered when
  // an agent-telemetry-capable repository is available: an explicit
  // `agentTelemetryRepository` (tests) or the results repository (which also
  // exposes `updateAgentTelemetry`), built from a ready-made repo or the
  // injected pool (production).
  const agentTelemetryRepository: AgentTelemetryRepository | undefined =
    options.agentTelemetryRepository ?? resultsRepository;
  if (agentTelemetryRepository) {
    await app.register(agentTelemetryRoutePlugin, {
      repository: agentTelemetryRepository,
    });
  }

  // Agent download route (Task 16.4) — `GET /agent/download`. Always registered:
  // the Portal provides the Telemetry_Agent download link regardless of DB or
  // auth state (Req 6.1). The completion view (Task 14.4) surfaces this link
  // with the persisted `test_result_id` embedded via `agentDownloadInfo`. The
  // agent is optional; the Portal fully functions with no agent installed,
  // persisting null agent fields (Req 6.8).
  await app.register(agentDownloadRoutePlugin, {
    agentScriptPath: options.agentScriptPath,
  });

  return app;
}
