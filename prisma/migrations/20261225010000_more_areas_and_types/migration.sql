-- The same folding as searchKey in src/common/fields.ts
-- OR REPLACE: on a new database, an earlier migration leaves it in the same session
CREATE OR REPLACE FUNCTION pg_temp.search_key(value TEXT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT trim(regexp_replace(
    translate(lower(regexp_replace(value, '[\u064B-\u0652\u0640]', '', 'g')),
      'أإآةى٠١٢٣٤٥٦٧٨٩', 'اااهي0123456789'),
    '\s+', ' ', 'g'))
$$;

-- Areas and types that older lists use. A name already on the list is left as it is.
INSERT INTO "districts" ("id", "name_ar", "name_key", "updated_at")
SELECT gen_random_uuid(), name, pg_temp.search_key(name), now()
FROM unnest(ARRAY['الأحياء', 'الميناء', 'أبو عشرة']) AS name
ON CONFLICT ("name_key") DO NOTHING;

INSERT INTO "indigent_types" ("id", "name_ar", "name_en", "name_key", "updated_at")
SELECT gen_random_uuid(), ar, en, pg_temp.search_key(ar), now()
FROM (VALUES
  ('أيتام', 'Orphans'), ('مرضى', 'Sick'), ('ذوي احتياجات خاصة', 'People with special needs'),
  ('هَجر', 'Deserted wives'), ('عاطلين عن العمل', 'Unemployed'), ('كبار السن', 'Elderly')
) AS t(ar, en)
ON CONFLICT ("name_key") DO NOTHING;
