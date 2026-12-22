-- AlterTable
ALTER TABLE "aid" ADD COLUMN     "cancel_reason" TEXT,
ADD COLUMN     "cancelled_at" TIMESTAMPTZ,
ADD COLUMN     "cancelled_by" UUID;

-- CreateIndex
CREATE INDEX "indigent_requests_indigent_id_idx" ON "indigent_requests"("indigent_id");

-- AddForeignKey
ALTER TABLE "aid" ADD CONSTRAINT "aid_cancelled_by_fkey" FOREIGN KEY ("cancelled_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
