import type { Knex } from "knex";

const tableName = "document_chunks";

export async function up(knex: Knex): Promise<void> {
  const embeddingDim = Number.parseInt(
    process.env.DOCUMENT_EMBEDDING_DIM || "1024",
    10
  );
  const dim = Number.isFinite(embeddingDim) && embeddingDim > 0 ? embeddingDim : 1024;

  await knex.schema.createTable(tableName, (table) => {
    table.uuid("id").primary();
    table
      .uuid("document_id")
      .notNullable()
      .references("id")
      .inTable("documents")
      .onDelete("CASCADE");
    table.integer("page_number").notNullable();
    table.integer("chunk_index").notNullable();
    table.text("section_heading").nullable();
    table.string("extraction_method", 24).notNullable().defaultTo("pymupdf");
    table.integer("token_count").notNullable().defaultTo(0);
    table.text("content").notNullable();
    table.specificType("embedding", `vector(${dim})`).nullable();
    table.specificType("search_vector", "tsvector").nullable();
    table.timestamp("created_at").notNullable().defaultTo(knex.fn.now());

    table.unique(["document_id", "chunk_index"], {
      indexName: "uq_document_chunks_doc_idx",
    });
    table.index(["document_id", "page_number"], "idx_document_chunks_doc_page");
  });

  await knex.raw(`
    CREATE INDEX idx_document_chunks_fts ON "${tableName}" USING GIN (search_vector);
  `);

  await knex.raw(`
    CREATE INDEX idx_document_chunks_embedding_hnsw
    ON "${tableName}"
    USING hnsw (embedding vector_cosine_ops)
    WITH (m = 16, ef_construction = 64);
  `);
}

export async function down(knex: Knex): Promise<void> {
  await knex.schema.dropTableIfExists(tableName);
}
