-- One permission for all managed lists, not only aid categories
ALTER TYPE "AdminPermissionKey" RENAME VALUE 'categories.manage' TO 'lists.manage';

-- The same folding as searchKey in src/common/fields.ts
CREATE FUNCTION pg_temp.search_key(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT trim(regexp_replace(
    translate(lower(regexp_replace(value, '[\u064B-\u0652\u0640]', '', 'g')),
      'أإآةى٠١٢٣٤٥٦٧٨٩', 'اااهي0123456789'),
    '\s+', ' ', 'g'))
$$;

-- CreateTable
CREATE TABLE "districts" (
    "id" UUID NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "name_key" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "districts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indigent_types" (
    "id" UUID NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "name_key" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "indigent_types_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indigent_type_links" (
    "indigent_id" UUID NOT NULL,
    "type_id" UUID NOT NULL,

    CONSTRAINT "indigent_type_links_pkey" PRIMARY KEY ("indigent_id","type_id")
);

ALTER TABLE "aid_categories" ADD COLUMN "name_key" TEXT;
UPDATE "aid_categories" SET "name_key" = pg_temp.search_key("name_ar");
ALTER TABLE "aid_categories" ALTER COLUMN "name_key" SET NOT NULL;
ALTER TABLE "charities" ADD COLUMN "district_id" UUID;
ALTER TABLE "indigents" ADD COLUMN "district_id" UUID;

-- CreateIndex
CREATE UNIQUE INDEX "districts_name_key_key" ON "districts"("name_key");
CREATE UNIQUE INDEX "indigent_types_name_key_key" ON "indigent_types"("name_key");
CREATE UNIQUE INDEX "aid_categories_name_key_key" ON "aid_categories"("name_key");
CREATE INDEX "indigent_type_links_type_id_idx" ON "indigent_type_links"("type_id");
CREATE INDEX "indigents_district_id_idx" ON "indigents"("district_id");

-- AddForeignKey
ALTER TABLE "charities" ADD CONSTRAINT "charities_district_id_fkey" FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "indigents" ADD CONSTRAINT "indigents_district_id_fkey" FOREIGN KEY ("district_id") REFERENCES "districts"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "indigent_type_links" ADD CONSTRAINT "indigent_type_links_indigent_id_fkey" FOREIGN KEY ("indigent_id") REFERENCES "indigents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "indigent_type_links" ADD CONSTRAINT "indigent_type_links_type_id_fkey" FOREIGN KEY ("type_id") REFERENCES "indigent_types"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Starting entries, to be edited in the app
INSERT INTO "districts" ("id", "name_ar", "name_key", "updated_at")
SELECT gen_random_uuid(), name, pg_temp.search_key(name), now()
FROM unnest(ARRAY['الدهار', 'السقالة', 'السلام', 'حفر الباطن', 'الوفاء والأمل', 'مبارك 11']) AS name;

INSERT INTO "indigent_types" ("id", "name_ar", "name_en", "name_key", "updated_at")
SELECT gen_random_uuid(), ar, en, pg_temp.search_key(ar), now()
FROM (VALUES ('أرامل', 'Widows'), ('مطلقات', 'Divorced women'), ('فقراء', 'Poor'), ('غارمين', 'Debtors')) AS t(ar, en);

INSERT INTO "aid_categories" ("id", "name_ar", "name_en", "name_key", "unit_type", "duplicate_window_days", "updated_at")
SELECT gen_random_uuid(), ar, en, pg_temp.search_key(ar), unit::"UnitType", days, now()
FROM (VALUES
  ('مال', 'Money', 'money', 30), ('غذاء', 'Food', 'quantity', 14), ('ملابس', 'Clothes', 'quantity', 60),
  ('علاج', 'Medical', 'money', 30), ('تعليم', 'Education', 'money', 90), ('إيجار', 'Rent', 'money', 30),
  ('بطاطين', 'Blankets', 'quantity', 180)
) AS t(ar, en, unit, days)
ON CONFLICT ("name_key") DO NOTHING;

-- Areas typed so far become entries, and their records point at them
INSERT INTO "districts" ("id", "name_ar", "name_key", "updated_at")
SELECT gen_random_uuid(), min(trim(area)), pg_temp.search_key(area), now()
FROM (
  SELECT area FROM "charities"
  UNION ALL SELECT area FROM "indigents"
  UNION ALL SELECT payload->>'area' FROM "indigent_requests"
) AS typed
WHERE trim(area) <> ''
GROUP BY pg_temp.search_key(area)
ON CONFLICT ("name_key") DO NOTHING;

UPDATE "charities" c SET "district_id" = d.id FROM "districts" d WHERE d.name_key = pg_temp.search_key(c.area);
UPDATE "indigents" i SET "district_id" = d.id FROM "districts" d WHERE d.name_key = pg_temp.search_key(i.area);
UPDATE "indigent_requests" r
SET "payload" = (payload - 'area') || jsonb_build_object(
  'districtId', (SELECT d.id FROM "districts" d WHERE d.name_key = pg_temp.search_key(r.payload->>'area')),
  'typeIds', '[]'::jsonb)
WHERE r.type = 'add';

ALTER TABLE "charities" DROP COLUMN "area";
ALTER TABLE "indigents" DROP COLUMN "area";
