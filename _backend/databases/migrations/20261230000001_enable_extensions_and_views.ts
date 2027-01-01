import type { Knex } from "knex";

export async function up(knex: Knex): Promise<void> {
  const matrixSchema = process.env.MATRIX_DB_SCHEMA || "matrix";

  await knex.raw(`CREATE EXTENSION IF NOT EXISTS vector SCHEMA public;`);
  await knex.raw(`CREATE EXTENSION IF NOT EXISTS unaccent SCHEMA public;`);
  await knex.raw(`CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public;`);

  await knex.raw(`
    CREATE OR REPLACE VIEW users AS
    SELECT
      u.id,
      u.name,
      u.username,
      u.avatar,
      u.uuid,
      u.user_type,
      u.others,
      u.created_at,
      u.deleted_at,
      u.blocked_at
    FROM ${matrixSchema}.users u;
  `);

  await knex.raw(`
    CREATE OR REPLACE VIEW entities AS
    SELECT
      e.id,
      e.name,
      e.tagline,
      e.logo,
      e.created_at,
      e.deleted_at
    FROM ${matrixSchema}.entities e;
  `);

  await knex.raw(`
    CREATE OR REPLACE VIEW roles AS
    SELECT
      r.id,
      r.name,
      r.code,
      r.permissions,
      r.is_system,
      r.created_at,
      r.deleted_at
    FROM ${matrixSchema}.roles r;
  `);

  await knex.raw(`
    CREATE OR REPLACE VIEW user_roles AS
    SELECT
      ur.id,
      ur.user_id,
      ur.role_id,
      ur.created_at,
      ur.deleted_at
    FROM ${matrixSchema}.user_roles ur;
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.raw(`DROP VIEW IF EXISTS user_roles CASCADE;`);
  await knex.raw(`DROP VIEW IF EXISTS roles CASCADE;`);
  await knex.raw(`DROP VIEW IF EXISTS entities CASCADE;`);
  await knex.raw(`DROP VIEW IF EXISTS users CASCADE;`);
}
