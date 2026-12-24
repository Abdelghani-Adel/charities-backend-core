-- Agreement to share data is no longer recorded, in the registry or in requests.
UPDATE "indigent_requests" SET "payload" = "payload" - 'consentGiven'
WHERE "type" = 'add' AND "payload" ? 'consentGiven';

ALTER TABLE "indigents" DROP COLUMN "consent_given";
