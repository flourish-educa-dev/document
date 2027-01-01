import knex, { type Knex } from "knex";
import { getDocumentConfig } from "../config";

const globalForDocumentDb = globalThis as unknown as {
  __documentKnexInstance?: Knex;
};

export function getDocumentDb(): Knex {
  if (!globalForDocumentDb.__documentKnexInstance) {
    const cfg = getDocumentConfig();
    globalForDocumentDb.__documentKnexInstance = knex({
      client: "pg",
      connection: {
        host: process.env.DOCUMENT_DB_HOST ?? process.env.AUTH_DB_HOST ?? "127.0.0.1",
        port: Number(process.env.DOCUMENT_DB_PORT ?? process.env.AUTH_DB_PORT ?? 5432),
        user: process.env.DOCUMENT_DB_USERNAME ?? process.env.AUTH_DB_USERNAME ?? "postgres",
        password: process.env.DOCUMENT_DB_PASSWORD ?? process.env.AUTH_DB_PASSWORD ?? "",
        database: process.env.DOCUMENT_DB_DATABASE ?? process.env.AUTH_DB_DATABASE ?? "flourish",
      },
      searchPath: [cfg.dbSchema, "public"],
      pool: {
        min: 0,
        max: 10,
        afterCreate: (conn: any, done: (err: any, conn: any) => void) => {
          conn.query(`CREATE SCHEMA IF NOT EXISTS "${cfg.dbSchema}";`, (err: any) =>
            done(err, conn)
          );
        },
      },
    });
  }
  return globalForDocumentDb.__documentKnexInstance;
}

export const documentDb = new Proxy((() => {}) as unknown as Knex, {
  get(_target, prop) {
    const inst = getDocumentDb() as any;
    const value = inst[prop];
    return typeof value === "function" ? value.bind(inst) : value;
  },
  apply(_target, _thisArg, argArray) {
    const inst = getDocumentDb() as any;
    return inst(...argArray);
  },
}) as Knex;
