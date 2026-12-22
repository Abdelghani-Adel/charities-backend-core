-- AlterTable
ALTER TABLE "contributions" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ;

-- CreateIndex
CREATE INDEX "contributions_case_id_idx" ON "contributions"("case_id");

-- CreateIndex
CREATE INDEX "fundraising_cases_indigent_id_idx" ON "fundraising_cases"("indigent_id");

-- CreateIndex
CREATE INDEX "fundraising_cases_charity_id_idx" ON "fundraising_cases"("charity_id");

-- CreateIndex
CREATE INDEX "fundraising_cases_status_created_at_idx" ON "fundraising_cases"("status", "created_at");

-- AddForeignKey
ALTER TABLE "fundraising_cases" ADD CONSTRAINT "fundraising_cases_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "contributions" ADD CONSTRAINT "contributions_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
