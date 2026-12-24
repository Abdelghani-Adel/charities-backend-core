-- Health and income are no longer kept about anyone, in the registry or in requests.
-- The activity log is append-only, so entries from before this keep what they said.
UPDATE "indigent_requests"
SET "payload" = "payload" - 'monthlyIncome' - 'healthConditions'
WHERE "type" = 'add' AND "payload" ?| ARRAY['monthlyIncome', 'healthConditions'];

UPDATE "indigent_requests"
SET "payload" = "payload"
  #- '{before,monthlyIncome}' #- '{before,healthConditions}'
  #- '{after,monthlyIncome}' #- '{after,healthConditions}'
WHERE "type" = 'edit'
  AND ("payload" -> 'before' ?| ARRAY['monthlyIncome', 'healthConditions']
    OR "payload" -> 'after' ?| ARRAY['monthlyIncome', 'healthConditions']);

ALTER TABLE "indigents" DROP COLUMN "monthly_income", DROP COLUMN "health_conditions";
