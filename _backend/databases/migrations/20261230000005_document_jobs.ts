import type { Knex } from "knex";

const tableName = "document_jobs";

export async function up(knex: Knex): Promise<void> {
  await knex.schema.createTable(tableName, (table) => {
    table.uuid("id").primary();
    table
      .uuid("document_id")
      .notNullable()
      .references("id")
      .inTable("documents")
      .onDelete("CASCADE");
    table.string("job_type", 32).notNullable().defaultTo("process_pdf");
    table.string("status", 32).notNullable().defaultTo("queued");
    table.integer("attempt_count").notNullable().defaultTo(0);
    table.integer("max_attempts").notNullable().defaultTo(3);
    table.text("error_message").nullable();
    table.jsonb("progress_info").notNullable().defaultTo("{}");
    table.string("locked_by", 128).nullable();
    table.timestamp("locked_at").nullable();
    table.timestamp("started_at").nullable();
    table.timestamp("completed_at").nullable();
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());
    table.timestamp("updated_at").notNullable().defaultTo(knex.fn.now());

    table.index(["status", "created_at"], "idx_document_jobs_queue");
    table.index(["document_id", "created_at"], "idx_document_jobs_doc");
  });

  // Cegah duplikasi job aktif untuk dokumen yang sama
  await knex.raw(`
    CREATE UNIQUE INDEX uq_document_jobs_active_doc
    ON "${tableName}" (document_id)
    WHERE status IN ('queued', 'running');
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tableName);
}
