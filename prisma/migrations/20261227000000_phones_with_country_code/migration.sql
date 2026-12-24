-- The same spelling as normalizePhone in src/indigents/indigents.schemas.ts: 201001234567 is 01001234567
UPDATE "indigents"
SET "phones" = ARRAY(
  SELECT regexp_replace(phone, '^20(1[0125][0-9]{8})$', '0\1')
  FROM unnest("phones") WITH ORDINALITY AS list(phone, place)
  ORDER BY place
)
WHERE EXISTS (SELECT 1 FROM unnest("phones") AS phone WHERE phone ~ '^20(1[0125][0-9]{8})$');
