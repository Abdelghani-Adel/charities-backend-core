-- Lets the usual permissions of an employee be switched off one by one. Empty for
-- everyone, so nobody loses anything.
CREATE TYPE "EmployeeDefaultKey" AS ENUM ('indigents.search', 'indigents.request', 'aid.record', 'abuse.report', 'fundraising.contribute', 'reports.view_own');
ALTER TABLE "users" ADD COLUMN "withheld_permissions" "EmployeeDefaultKey"[] NOT NULL DEFAULT ARRAY[]::"EmployeeDefaultKey"[];
