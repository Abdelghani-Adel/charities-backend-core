-- The same folding as nameSearchKey in src/common/fields.ts: "عبد الله" and "عبدالله" are one name
UPDATE "indigents"
SET "search_name" = regexp_replace("search_name", '(^| )عبد (?=\S)', '\1عبد', 'g')
WHERE "search_name" ~ '(^| )عبد \S';
