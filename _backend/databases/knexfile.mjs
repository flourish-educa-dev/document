import "dotenv/config";

const schema = process.env.DOCUMENT_DB_SCHEMA ?? "document";

export const documentDbConfig = {
  client: "pg",
  connection: {
    host: process.env.DOCUMENT_DB_HOST ?? process.env.AUTH_DB_HOST ?? "127.0.0.1",
    port: Number(process.env.DOCUMENT_DB_PORT ?? process.env.AUTH_DB_PORT ?? 5432),
    user: process.env.DOCUMENT_DB_USERNAME ?? process.env.AUTH_DB_USERNAME ?? "postgres",
    password: process.env.DOCUMENT_DB_PASSWORD ?? process.env.AUTH_DB_PASSWORD ?? "",
    database: process.env.DOCUMENT_DB_DATABASE ?? process.env.AUTH_DB_DATABASE ?? "flourish",
  },
  searchPath: [schema, "public"],
  pool: {
    min: 0,
    max: 10,
    afterCreate: (conn, done) => {
      conn.query(`CREATE SCHEMA IF NOT EXISTS "${schema}";`, (err) => done(err, conn));
    },
  },
  migrations: {
    directory: "./migrations",
    extension: "ts",
    tableName: "knex_migrations",
  },
  seeds: {
    directory: "./seeds",
    extension: "ts",
  },
};

export default documentDbConfig;
