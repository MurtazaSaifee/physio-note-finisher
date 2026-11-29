import { describe, expect, it } from "vitest";

import {
  isConnectionStale,
  parseDsqlDatabaseUrl,
  RecyclingPool,
} from "../../src/data/dsqlPool.js";

const limits = { maxAgeMs: 1_000, maxIdleMs: 100 };

describe("isConnectionStale", () => {
  it("keeps a young connection that is in use or recently released", () => {
    expect(isConnectionStale({ createdAt: 0, releasedAt: undefined }, 500, limits)).toBe(false);
    expect(isConnectionStale({ createdAt: 0, releasedAt: 450 }, 500, limits)).toBe(false);
  });

  it("drops a connection that sat idle too long, such as across a frozen Lambda", () => {
    expect(isConnectionStale({ createdAt: 0, releasedAt: 300 }, 400, limits)).toBe(true);
  });

  it("drops a connection near DSQL's one-hour limit even if it was just used", () => {
    expect(isConnectionStale({ createdAt: 0, releasedAt: 990 }, 1_000, limits)).toBe(true);
  });
});

describe("parseDsqlDatabaseUrl", () => {
  it("reads host, user, database and the region from the DSQL hostname", () => {
    expect(
      parseDsqlDatabaseUrl("postgresql://app@abc123.dsql.ap-south-1.on.aws:5432/postgres", {}),
    ).toEqual({
      hostname: "abc123.dsql.ap-south-1.on.aws",
      region: "ap-south-1",
      user: "app",
      database: "postgres",
      port: 5432,
      poolMax: 2,
    });
  });

  it("refuses a URL with a password, since tokens replace passwords", () => {
    expect(() =>
      parseDsqlDatabaseUrl("postgresql://app:secret@abc.dsql.ap-south-1.on.aws/postgres", {}),
    ).toThrow(/must not contain a password/);
  });

  it("takes AWS_REGION and DATABASE_POOL_MAX from the environment", () => {
    const config = parseDsqlDatabaseUrl("postgresql://admin@db.example.test/postgres", {
      AWS_REGION: "eu-west-1",
      DATABASE_POOL_MAX: "1",
    });
    expect(config.region).toBe("eu-west-1");
    expect(config.poolMax).toBe(1);
  });
});

const databaseUrl = process.env.DATABASE_URL?.trim();

describe.runIf(Boolean(databaseUrl))("RecyclingPool against PostgreSQL", () => {
  it("replaces an idle connection after the idle limit and keeps a recent one", async () => {
    let now = 0;
    const pool = new RecyclingPool(
      { connectionString: databaseUrl, max: 1 },
      { limits, now: () => now },
    );
    try {
      const pid = async () =>
        (await pool.query<{ pid: number }>("select pg_backend_pid() as pid")).rows[0]!.pid;

      const first = await pid();
      now = 50;
      expect(await pid()).toBe(first);

      now = 500;
      const replaced = await pid();
      expect(replaced).not.toBe(first);
      expect(pool.totalCount).toBe(1);

      const client = await pool.connect();
      try {
        const { rows } = await client.query<{ pid: number }>("select pg_backend_pid() as pid");
        expect(rows[0]!.pid).toBe(replaced);
      } finally {
        client.release();
      }
    } finally {
      await pool.end();
    }
  });
});
