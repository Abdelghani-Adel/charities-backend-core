-- CreateEnum
CREATE TYPE "Role" AS ENUM ('super_admin', 'admin', 'charity_owner', 'charity_employee');

-- CreateEnum
CREATE TYPE "AdminPermissionKey" AS ENUM ('charities.manage', 'indigents.review', 'abuse.moderate', 'categories.manage', 'reports.view_all', 'users.reset_password', 'audit.view');

-- CreateEnum
CREATE TYPE "Language" AS ENUM ('ar', 'en');

-- CreateEnum
CREATE TYPE "CharityStatus" AS ENUM ('active', 'suspended');

-- CreateEnum
CREATE TYPE "Gender" AS ENUM ('male', 'female');

-- CreateEnum
CREATE TYPE "IndigentStatus" AS ENUM ('active', 'inactive', 'moved', 'deceased');

-- CreateEnum
CREATE TYPE "IndigentRequestType" AS ENUM ('add', 'edit');

-- CreateEnum
CREATE TYPE "IndigentRequestStatus" AS ENUM ('pending', 'approved', 'rejected', 'changes_requested');

-- CreateEnum
CREATE TYPE "UnitType" AS ENUM ('money', 'quantity');

-- CreateEnum
CREATE TYPE "AidVisibility" AS ENUM ('public', 'private');

-- CreateEnum
CREATE TYPE "AidStatus" AS ENUM ('active', 'cancelled');

-- CreateEnum
CREATE TYPE "AbuseReportStatus" AS ENUM ('pending', 'confirmed', 'rejected');

-- CreateEnum
CREATE TYPE "FundraisingCaseStatus" AS ENUM ('open', 'funded', 'closed', 'cancelled');

-- CreateEnum
CREATE TYPE "AttachmentOwnerType" AS ENUM ('indigent', 'request', 'aid', 'abuse_report', 'case', 'charity');

-- CreateTable
CREATE TABLE "users" (
    "id" UUID NOT NULL,
    "username" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "phone" TEXT,
    "email" TEXT,
    "password_hash" TEXT NOT NULL,
    "role" "Role" NOT NULL,
    "charity_id" UUID,
    "must_change_password" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "preferred_language" "Language" NOT NULL DEFAULT 'ar',
    "failed_login_count" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ,
    "last_login_at" TIMESTAMPTZ,
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admin_permissions" (
    "user_id" UUID NOT NULL,
    "permission" "AdminPermissionKey" NOT NULL,
    "granted_by" UUID NOT NULL,
    "granted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "admin_permissions_pkey" PRIMARY KEY ("user_id","permission")
);

-- CreateTable
CREATE TABLE "sessions" (
    "id" UUID NOT NULL,
    "token_hash" TEXT NOT NULL,
    "user_id" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "ip" TEXT,
    "user_agent" TEXT,

    CONSTRAINT "sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "charities" (
    "id" UUID NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "license_number" TEXT NOT NULL,
    "address" TEXT,
    "area" TEXT,
    "phone" TEXT,
    "email" TEXT,
    "logo_file_key" TEXT,
    "license_document_file_key" TEXT,
    "status" "CharityStatus" NOT NULL DEFAULT 'active',
    "created_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "charities_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indigents" (
    "id" UUID NOT NULL,
    "national_id" CHAR(14) NOT NULL,
    "full_name" TEXT NOT NULL,
    "birth_date" DATE NOT NULL,
    "gender" "Gender" NOT NULL,
    "phones" TEXT[],
    "address" TEXT,
    "area" TEXT,
    "marital_status" TEXT,
    "dependents_count" INTEGER,
    "occupation" TEXT,
    "monthly_income" DECIMAL(12,2),
    "health_conditions" TEXT,
    "needs_description" TEXT,
    "status" "IndigentStatus" NOT NULL DEFAULT 'active',
    "is_flagged" BOOLEAN NOT NULL DEFAULT false,
    "consent_given" BOOLEAN NOT NULL DEFAULT false,
    "consent_document_file_key" TEXT,
    "created_by_charity_id" UUID,
    "approved_by" UUID,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "indigents_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "indigent_requests" (
    "id" UUID NOT NULL,
    "type" "IndigentRequestType" NOT NULL,
    "indigent_id" UUID,
    "national_id" CHAR(14),
    "charity_id" UUID,
    "submitted_by" UUID NOT NULL,
    "payload" JSONB NOT NULL,
    "reason" TEXT,
    "status" "IndigentRequestStatus" NOT NULL DEFAULT 'pending',
    "reviewed_by" UUID,
    "review_note" TEXT,
    "submitted_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ,

    CONSTRAINT "indigent_requests_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "aid_categories" (
    "id" UUID NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT,
    "unit_type" "UnitType" NOT NULL,
    "duplicate_window_days" INTEGER NOT NULL DEFAULT 30,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "aid_categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "aid" (
    "id" UUID NOT NULL,
    "indigent_id" UUID NOT NULL,
    "charity_id" UUID NOT NULL,
    "category_id" UUID NOT NULL,
    "amount" DECIMAL(12,2),
    "quantity" DECIMAL(12,2),
    "description" TEXT,
    "aid_date" DATE NOT NULL,
    "visibility" "AidVisibility" NOT NULL DEFAULT 'public',
    "duplicate_override_reason" TEXT,
    "batch_id" UUID,
    "recorded_by" UUID NOT NULL,
    "status" "AidStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "aid_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "abuse_reports" (
    "id" UUID NOT NULL,
    "indigent_id" UUID NOT NULL,
    "charity_id" UUID NOT NULL,
    "submitted_by" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "incident_date" DATE,
    "status" "AbuseReportStatus" NOT NULL DEFAULT 'pending',
    "reviewed_by" UUID,
    "review_note" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewed_at" TIMESTAMPTZ,

    CONSTRAINT "abuse_reports_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "fundraising_cases" (
    "id" UUID NOT NULL,
    "indigent_id" UUID NOT NULL,
    "charity_id" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "case_type" TEXT NOT NULL,
    "target_amount" DECIMAL(12,2) NOT NULL,
    "deadline" DATE,
    "status" "FundraisingCaseStatus" NOT NULL DEFAULT 'open',
    "outcome_note" TEXT,
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "fundraising_cases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "contributions" (
    "id" UUID NOT NULL,
    "case_id" UUID NOT NULL,
    "charity_id" UUID,
    "source_name" TEXT,
    "amount" DECIMAL(12,2) NOT NULL,
    "contribution_date" DATE NOT NULL,
    "notes" TEXT,
    "recorded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "contributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "attachments" (
    "id" UUID NOT NULL,
    "owner_type" "AttachmentOwnerType" NOT NULL,
    "owner_id" UUID NOT NULL,
    "file_key" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "file_type" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "uploaded_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" BIGSERIAL NOT NULL,
    "actor_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "user_agent" TEXT,
    "request_id" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "type" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "is_read" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_username_key" ON "users"("username");

-- CreateIndex
CREATE INDEX "users_charity_id_idx" ON "users"("charity_id");

-- CreateIndex
CREATE UNIQUE INDEX "sessions_token_hash_key" ON "sessions"("token_hash");

-- CreateIndex
CREATE INDEX "sessions_user_id_idx" ON "sessions"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "charities_license_number_key" ON "charities"("license_number");

-- CreateIndex
CREATE UNIQUE INDEX "indigents_national_id_key" ON "indigents"("national_id");

-- CreateIndex
CREATE INDEX "indigent_requests_status_submitted_at_idx" ON "indigent_requests"("status", "submitted_at");

-- CreateIndex
CREATE INDEX "indigent_requests_national_id_idx" ON "indigent_requests"("national_id");

-- CreateIndex
CREATE INDEX "aid_indigent_id_category_id_aid_date_idx" ON "aid"("indigent_id", "category_id", "aid_date");

-- CreateIndex
CREATE INDEX "aid_charity_id_aid_date_idx" ON "aid"("charity_id", "aid_date");

-- CreateIndex
CREATE INDEX "abuse_reports_indigent_id_idx" ON "abuse_reports"("indigent_id");

-- CreateIndex
CREATE INDEX "attachments_owner_type_owner_id_idx" ON "attachments"("owner_type", "owner_id");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_actor_id_created_at_idx" ON "audit_logs"("actor_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "notifications_user_id_is_read_idx" ON "notifications"("user_id", "is_read");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_permissions" ADD CONSTRAINT "admin_permissions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "admin_permissions" ADD CONSTRAINT "admin_permissions_granted_by_fkey" FOREIGN KEY ("granted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "indigents" ADD CONSTRAINT "indigents_created_by_charity_id_fkey" FOREIGN KEY ("created_by_charity_id") REFERENCES "charities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "indigent_requests" ADD CONSTRAINT "indigent_requests_indigent_id_fkey" FOREIGN KEY ("indigent_id") REFERENCES "indigents"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "indigent_requests" ADD CONSTRAINT "indigent_requests_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "aid" ADD CONSTRAINT "aid_indigent_id_fkey" FOREIGN KEY ("indigent_id") REFERENCES "indigents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "aid" ADD CONSTRAINT "aid_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "aid" ADD CONSTRAINT "aid_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "aid_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abuse_reports" ADD CONSTRAINT "abuse_reports_indigent_id_fkey" FOREIGN KEY ("indigent_id") REFERENCES "indigents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "abuse_reports" ADD CONSTRAINT "abuse_reports_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fundraising_cases" ADD CONSTRAINT "fundraising_cases_indigent_id_fkey" FOREIGN KEY ("indigent_id") REFERENCES "indigents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "fundraising_cases" ADD CONSTRAINT "fundraising_cases_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_case_id_fkey" FOREIGN KEY ("case_id") REFERENCES "fundraising_cases"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_actor_id_fkey" FOREIGN KEY ("actor_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- ─── Hand-written rules (not expressible in schema.prisma) ──────────────────

-- Charity roles belong to a charity; platform roles never do.
ALTER TABLE "users" ADD CONSTRAINT "users_role_charity_check" CHECK (
  ("role" IN ('charity_owner', 'charity_employee') AND "charity_id" IS NOT NULL)
  OR ("role" IN ('super_admin', 'admin') AND "charity_id" IS NULL)
);

-- Exactly one super admin.
CREATE UNIQUE INDEX "users_single_super_admin" ON "users" ("role") WHERE "role" = 'super_admin';

-- Usernames are stored lower-case.
ALTER TABLE "users" ADD CONSTRAINT "users_username_lowercase_check" CHECK ("username" = lower("username"));

-- One pending add request per National ID.
CREATE UNIQUE INDEX "indigent_requests_one_pending_add" ON "indigent_requests" ("national_id")
  WHERE "type" = 'add' AND "status" = 'pending';

-- National ID is 14 digits.
ALTER TABLE "indigents" ADD CONSTRAINT "indigents_national_id_format_check" CHECK ("national_id" ~ '^[0-9]{14}$');

-- The audit log is append-only (FR-H1, BR-6).
CREATE FUNCTION "audit_logs_reject_change"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "audit_logs_append_only"
  BEFORE UPDATE OR DELETE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_reject_change"();

CREATE TRIGGER "audit_logs_no_truncate"
  BEFORE TRUNCATE ON "audit_logs"
  FOR EACH STATEMENT EXECUTE FUNCTION "audit_logs_reject_change"();
