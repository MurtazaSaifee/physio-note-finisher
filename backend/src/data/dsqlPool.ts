import { DsqlSigner } from "@aws-sdk/dsql-signer";
import pg from "pg";

/**
 * Connection pool for Aurora DSQL.
 *
 * DSQL has no passwords: each new connection signs a short-lived IAM token
 * (pg calls the `password` function once per connection). DSQL also closes any
 * connection after 60 minutes, and a Lambda sandbox can sit frozen for a long
 * time between requests, so a pooled connection may be dead when it is next
 * used. pg-pool's own lifetime timers do not help there: they are timers, and
 * a frozen process runs none. So this pool checks each connection's age and
 * idle time at checkout and replaces any that are too old.
 */

export type ConnectionTimes = { createdAt: number; releasedAt: number | undefined };

export type ConnectionLimits = { maxAgeMs: number; maxIdleMs: number };

export const DEFAULT_CONNECTION_LIMITS: ConnectionLimits = {
  // DSQL ends connections at 60 minutes; stay well clear of that.
  maxAgeMs: 50 * 60 * 1000,
  // Longer than a burst of requests from one screen, shorter than a typical
  // gap between sessions, after which the sandbox was likely frozen.
  maxIdleMs: 5 * 60 * 1000,
};

export function isConnectionStale(
  times: ConnectionTimes,
  now: number,
  limits: ConnectionLimits = DEFAULT_CONNECTION_LIMITS,
): boolean {
  if (now - times.createdAt >= limits.maxAgeMs) {
    return true;
  }
  return times.releasedAt !== undefined && now - times.releasedAt >= limits.maxIdleMs;
}

const TIMES = Symbol("dsqlConnectionTimes");

type TimedClient = pg.PoolClient & { [TIMES]?: ConnectionTimes };

type ConnectCallback = (
  err: Error | undefined,
  client: pg.PoolClient | undefined,
  done: (release?: unknown) => void,
) => void;

export class RecyclingPool extends pg.Pool {
  private readonly limits: ConnectionLimits;
  private readonly now: () => number;

  constructor(
    config: pg.PoolConfig,
    options: { limits?: ConnectionLimits; now?: () => number } = {},
  ) {
    super(config);
    this.limits = options.limits ?? DEFAULT_CONNECTION_LIMITS;
    this.now = options.now ?? Date.now;
    this.on("connect", (client: TimedClient) => {
      client[TIMES] = { createdAt: this.now(), releasedAt: undefined };
    });
    this.on("release", (_err: Error | undefined, client: TimedClient) => {
      const times = client[TIMES];
      if (times) {
        times.releasedAt = this.now();
      }
    });
  }

  override connect(): Promise<pg.PoolClient>;
  override connect(callback: ConnectCallback): void;
  override connect(callback?: ConnectCallback): Promise<pg.PoolClient> | void {
    const fresh = this.connectFresh();
    if (!callback) {
      return fresh;
    }
    fresh.then(
      (client) => callback(undefined, client, (release) => client.release(release as Error)),
      (error: Error) => callback(error, undefined, () => undefined),
    );
  }

  private async connectFresh(): Promise<pg.PoolClient> {
    // Each pass either returns a fresh client or destroys a stale one, so the
    // loop ends once the stale idle clients are used up.
    for (let attempt = 0; attempt <= (this.options.max ?? 10); attempt += 1) {
      const client = (await super.connect()) as TimedClient;
      const times = client[TIMES];
      if (!times || !isConnectionStale(times, this.now(), this.limits)) {
        return client;
      }
      client.release(true);
    }
    return super.connect();
  }
}

export type DsqlConnectionConfig = {
  hostname: string;
  region: string;
  user: string;
  database: string;
  port: number;
  poolMax: number;
};

/**
 * Reads the DSQL target from a password-less DATABASE_URL such as
 * postgresql://app@<cluster>.dsql.ap-south-1.on.aws:5432/postgres.
 */
export function parseDsqlDatabaseUrl(
  databaseUrl: string,
  source: NodeJS.ProcessEnv = process.env,
): DsqlConnectionConfig {
  const url = new URL(databaseUrl);
  if (url.password) {
    throw new Error("DATABASE_URL must not contain a password when DATABASE_AUTH=dsql-iam");
  }
  const region =
    source.AWS_REGION?.trim() || /\.dsql\.([a-z0-9-]+)\.on\.aws$/.exec(url.hostname)?.[1];
  if (!region) {
    throw new Error("AWS_REGION is required when DATABASE_AUTH=dsql-iam");
  }
  const poolMax = Number(source.DATABASE_POOL_MAX?.trim() || "2");
  if (!Number.isInteger(poolMax) || poolMax < 1) {
    throw new Error("DATABASE_POOL_MAX must be a positive integer");
  }
  return {
    hostname: url.hostname,
    region,
    user: decodeURIComponent(url.username) || "admin",
    database: url.pathname.replace(/^\//, "") || "postgres",
    port: Number(url.port || "5432"),
    poolMax,
  };
}

export function createDsqlPool(config: DsqlConnectionConfig): RecyclingPool {
  const signer = new DsqlSigner({ hostname: config.hostname, region: config.region });
  const signToken = () =>
    config.user === "admin" ? signer.getDbConnectAdminAuthToken() : signer.getDbConnectAuthToken();

  return new RecyclingPool({
    host: config.hostname,
    port: config.port,
    user: config.user,
    database: config.database,
    password: signToken,
    ssl: { rejectUnauthorized: true },
    max: config.poolMax,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: DEFAULT_CONNECTION_LIMITS.maxIdleMs,
    maxLifetimeSeconds: DEFAULT_CONNECTION_LIMITS.maxAgeMs / 1000,
  });
}
