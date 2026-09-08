/**
 * Database module.
 *
 * Owns the TLS PostgreSQL connection pool, the startup connectivity check, the
 * `test_results` migration, and the parameterized data access layer (Task 3).
 *
 * Task 3.2 provides the pool factory and connect check; the parameterized DAL
 * (Task 3.3) is layered on top of the pool exported here.
 */

export {
  createPool,
  poolConfigFromEnv,
  resolveTlsConfig,
  verifyConnection,
  ConnectionTimeoutError,
  OPTIONAL_TLS_ENV_VARS,
  type PoolConfigOptions,
  type TlsEnvOptions,
  type MandatoryTlsConfig,
  type QueryablePool,
} from './pool.js';

export {
  createRetentionRepository,
  type ParameterizedPool,
} from './retention-repository.js';

export {
  createTestResultsRepository,
  type TestResultsRepository,
  type InsertTestResult,
  // Re-exported under a distinct name to avoid colliding with the pool's
  // `QueryablePool` (which has a params-less `query`).
  type QueryablePool as ResultsQueryablePool,
} from './testResults.js';
