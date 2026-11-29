import { PrismaClient } from "@prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

import { createLogger } from "../observability/logger.js";
import { withConflictRetry } from "./conflictRetry.js";
import { createDsqlPool, parseDsqlDatabaseUrl } from "./dsqlPool.js";

type PrismaModelClient = {
  count: <T = unknown>(...args: unknown[]) => Promise<T>;
  create: <T = unknown>(...args: unknown[]) => Promise<T>;
  createMany: <T = unknown>(...args: unknown[]) => Promise<T>;
  delete: <T = unknown>(...args: unknown[]) => Promise<T>;
  deleteMany: <T = unknown>(...args: unknown[]) => Promise<T>;
  update: <T = unknown>(...args: unknown[]) => Promise<T>;
  updateMany: <T = unknown>(...args: unknown[]) => Promise<T>;
  upsert: <T = unknown>(...args: unknown[]) => Promise<T>;
  findMany: <T = unknown>(...args: unknown[]) => Promise<T>;
  findFirst: <T = unknown>(...args: unknown[]) => Promise<T>;
  findFirstOrThrow: <T = unknown>(...args: unknown[]) => Promise<T>;
  findUnique: <T = unknown>(...args: unknown[]) => Promise<T>;
  groupBy: <T = unknown>(...args: unknown[]) => Promise<T>;
};

const FALLBACK_MODEL_METHODS = [
  "count",
  "create",
  "createMany",
  "delete",
  "deleteMany",
  "update",
  "updateMany",
  "upsert",
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "groupBy",
] as const satisfies ReadonlyArray<keyof PrismaModelClient>;

const FALLBACK_MODEL_NAMES = [
  "clinic",
  "patient",
  "session",
  "progressNote",
  "customTemplateCategory",
  "customTemplate",
  "customTemplateCategoryLink",
  "appointment",
  "clinicianNotificationPreference",
  "devicePushToken",
  "googleCalendarConnection",
  "googleCalendarOAuthState",
  "user",
  "refreshToken",
  "exportRecord",
  "auditEvent",
  "otpState",
  "voiceJob",
  "patientConsent",
  "reminderDispatch",
  "usageCounter",
] as const;

const globalForPrisma = globalThis as typeof globalThis & {
  __physioPrismaClient?: PrismaClient;
};

function createFallbackModelClient(modelName: string): PrismaModelClient {
  const missingClient = async (): Promise<never> => {
    throw new Error(
      `Prisma client is not configured for ${modelName}. Set DATABASE_URL to use the real client.`,
    );
  };

  return Object.fromEntries(
    FALLBACK_MODEL_METHODS.map((methodName) => [methodName, missingClient]),
  ) as unknown as PrismaModelClient;
}

function createFallbackPrismaClient(): PrismaClient {
  const fallbackClient = Object.fromEntries(
    FALLBACK_MODEL_NAMES.map((modelName) => [
      modelName,
      createFallbackModelClient(modelName),
    ]),
  );

  return {
    ...fallbackClient,
    $transaction: async (): Promise<never> => {
      throw new Error(
        "Prisma client is not configured for transactions. Set DATABASE_URL to use the real client.",
      );
    },
    $disconnect: async () => undefined,
  } as unknown as PrismaClient;
}

function createPrismaClient(): PrismaClient {
  const databaseUrl = process.env.DATABASE_URL?.trim();

  if (!databaseUrl) {
    return createFallbackPrismaClient();
  }

  return withTransactionRetry(new PrismaClient({ adapter: createAdapter(databaseUrl) }));
}

/**
 * Every interactive transaction (`prisma.$transaction(async (tx) => ...)`) is
 * re-run when the database rejects it with a write conflict. Aurora DSQL does
 * this instead of waiting on row locks (see conflictRetry.ts). The callback
 * must therefore be safe to run twice: it may only touch the database through
 * `tx`, and its side effects outside the database must happen after it
 * returns. The array form is left alone, because its queries cannot be re-run.
 */
function withTransactionRetry(client: PrismaClient): PrismaClient {
  const original = client.$transaction.bind(client) as (...args: unknown[]) => Promise<unknown>;
  const retrying = (...args: unknown[]) =>
    typeof args[0] === "function"
      ? withConflictRetry(() => original(...args))
      : original(...args);
  // PrismaClient is itself a Proxy that refuses new properties, so wrap it.
  // A replacement assigned later (a test spy) takes precedence.
  let transaction: unknown = retrying;
  const replaceTransaction = (value: unknown) => {
    transaction = value;
    return true;
  };
  return new Proxy(client, {
    get(target, property, receiver) {
      return property === "$transaction" ? transaction : Reflect.get(target, property, receiver);
    },
    set(target, property, value, receiver) {
      return property === "$transaction"
        ? replaceTransaction(value)
        : Reflect.set(target, property, value, receiver);
    },
    defineProperty(target, property, descriptor) {
      return property === "$transaction"
        ? replaceTransaction(descriptor.value)
        : Reflect.defineProperty(target, property, descriptor);
    },
    getOwnPropertyDescriptor(target, property) {
      return property === "$transaction"
        ? { value: transaction, writable: true, enumerable: false, configurable: true }
        : Reflect.getOwnPropertyDescriptor(target, property);
    },
  });
}

const poolLogger = createLogger({ component: "dbPool" });

function createAdapter(databaseUrl: string): PrismaPg {
  const auth = process.env.DATABASE_AUTH?.trim() || "url";
  if (auth === "url") {
    return new PrismaPg({ connectionString: databaseUrl });
  }
  if (auth === "dsql-iam") {
    return new PrismaPg(createDsqlPool(parseDsqlDatabaseUrl(databaseUrl)), {
      disposeExternalPool: true,
      // A dropped idle connection is replaced on next use; log, never crash.
      onPoolError: (error) =>
        poolLogger.warn("db.pool.idle_client_error", { errorClass: error.name }),
    });
  }
  throw new Error("DATABASE_AUTH must be url or dsql-iam");
}

function ensurePrismaClient(): PrismaClient {
  const cached = globalForPrisma.__physioPrismaClient;
  if (cached && "auditEvent" in cached) {
    return cached;
  }
  return createPrismaClient();
}

export const prisma: PrismaClient = ensurePrismaClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__physioPrismaClient = prisma;
}

export default prisma;
