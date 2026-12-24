-- The same folding as searchKey in src/common/fields.ts: hamza on و and ى, and unseen direction marks
CREATE FUNCTION pg_temp.fold(value TEXT) RETURNS TEXT AS $$
  SELECT btrim(translate(value, 'ؤئ' || U&'\00AD\061C\200B\200C\200D\200E\200F\202A\202B\202C\202D\202E\2060\2066\2067\2068\2069\FEFF', 'وي'))
$$ LANGUAGE SQL IMMUTABLE;

UPDATE "indigents" SET "search_name" = pg_temp.fold("search_name")
WHERE "search_name" <> pg_temp.fold("search_name");

-- Two entries that differ only in this keep their keys, since a key is unique
UPDATE "districts" d SET "name_key" = pg_temp.fold(d."name_key")
WHERE d."name_key" <> pg_temp.fold(d."name_key")
  AND NOT EXISTS (SELECT 1 FROM "districts" o WHERE o."id" <> d."id" AND pg_temp.fold(o."name_key") = pg_temp.fold(d."name_key"));
UPDATE "indigent_types" d SET "name_key" = pg_temp.fold(d."name_key")
WHERE d."name_key" <> pg_temp.fold(d."name_key")
  AND NOT EXISTS (SELECT 1 FROM "indigent_types" o WHERE o."id" <> d."id" AND pg_temp.fold(o."name_key") = pg_temp.fold(d."name_key"));
UPDATE "aid_categories" d SET "name_key" = pg_temp.fold(d."name_key")
WHERE d."name_key" <> pg_temp.fold(d."name_key")
  AND NOT EXISTS (SELECT 1 FROM "aid_categories" o WHERE o."id" <> d."id" AND pg_temp.fold(o."name_key") = pg_temp.fold(d."name_key"));
