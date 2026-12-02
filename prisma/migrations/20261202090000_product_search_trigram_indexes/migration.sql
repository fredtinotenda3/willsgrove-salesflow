-- Catalogue search is case-insensitive substring matching (Prisma
-- `contains` + mode "insensitive" => ILIKE '%term%'), which the existing
-- btree index on "itemName" cannot serve, so every keystroke in a product
-- picker was a sequential scan. Trigram GIN indexes serve ILIKE directly.
-- pg_trgm is available on Neon and stock PostgreSQL.
CREATE EXTENSION IF NOT EXISTS pg_trgm;

CREATE INDEX IF NOT EXISTS "Product_itemName_trgm_idx" ON "Product" USING GIN ("itemName" gin_trgm_ops);
CREATE INDEX IF NOT EXISTS "Product_sapItemCode_trgm_idx" ON "Product" USING GIN ("sapItemCode" gin_trgm_ops);
