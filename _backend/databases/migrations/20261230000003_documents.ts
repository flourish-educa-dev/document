import type { Knex } from "knex";

const tableName = "documents";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tableName, (table) => {
    table.uuid("id").primary();
    table.integer("tenant_id").notNullable().defaultTo(1);
    table.integer("owner_id").notNullable();
    table
      .uuid("folder_id")
      .nullable()
      .references("id")
      .inTable("document_folders")
      .onDelete("SET NULL");
    table.text("original_filename").notNullable();
    table.text("storage_path").notNullable();
    table.string("mime_type", 128).notNullable().defaultTo("application/pdf");
    table.bigInteger("file_size").notNullable();
    table.string("checksum", 64).notNullable();
    table.integer("page_count").nullable();
    table.string("category", 64).notNullable().defaultTo("general");
    table.jsonb("tags").notNullable().defaultTo("[]");
    table.integer("document_year").nullable();
    table.string("visibility", 24).notNullable().defaultTo("tenant");
    table.jsonb("allowed_roles").notNullable().defaultTo("[]");
    table.jsonb("allowed_user_ids").notNullable().defaultTo("[]");
    table.jsonb("metadata").notNullable().defaultTo("{}");
    table.string("processing_status", 32).notNullable().defaultTo("pending");
    table.text("processing_error").nullable();
    table.timestamp("processed_at").nullable();
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("deleted_at").nullable();

    table.index(["tenant_id", "deleted_at", "created_at"], "idx_documents_tenant_active");
    table.index(["owner_id", "deleted_at"], "idx_documents_owner");
    table.index(["folder_id", "deleted_at"], "idx_documents_folder");
    table.index(["processing_status"], "idx_documents_status");
    table.index(["checksum"], "idx_documents_checksum");
    table.index(["document_year"], "idx_documents_year");
    table.index(["category"], "idx_documents_category");
    table.index(["visibility"], "idx_documents_visibility");
  });

  await knex.raw(`
    CREATE INDEX idx_documents_tags_gin ON "${tableName}" USING GIN (tags);
  `);
  await knex.raw(`
    CREATE INDEX idx_documents_filename_trgm ON "${tableName}" USING GIN (original_filename gin_trgm_ops);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tableName);
}
