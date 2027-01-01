import type { Knex } from "knex";

const tableName = "document_folders";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tableName, (table) => {
    table.uuid("id").primary();
    table.string("slug", 100).nullable();
    table.integer("tenant_id").notNullable().defaultTo(1);
    table
      .uuid("parent_id")
      .nullable()
      .references("id")
      .inTable(tableName)
      .onDelete("CASCADE");
    table.integer("owner_id").nullable();
    table.string("name", 255).notNullable();
    table.string("color", 32).notNullable().defaultTo("#0284c7");
    table.string("visibility", 24).notNullable().defaultTo("tenant");
    table.jsonb("allowed_roles").notNullable().defaultTo("[]");
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("deleted_at").nullable();

    table.unique(["tenant_id", "slug"]);
    table.index(["tenant_id", "parent_id", "deleted_at"], "idx_doc_folders_tree");
  });
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tableName);
}
