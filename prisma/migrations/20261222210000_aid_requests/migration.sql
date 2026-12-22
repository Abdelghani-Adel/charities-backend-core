-- AlterEnum
ALTER TYPE "IndigentRequestType" ADD VALUE 'aid_correct';
ALTER TYPE "IndigentRequestType" ADD VALUE 'aid_cancel';

-- AlterTable
ALTER TABLE "indigent_requests" ADD COLUMN     "aid_id" UUID;

-- CreateIndex
CREATE INDEX "indigent_requests_aid_id_idx" ON "indigent_requests"("aid_id");

-- AddForeignKey
ALTER TABLE "indigent_requests" ADD CONSTRAINT "indigent_requests_aid_id_fkey" FOREIGN KEY ("aid_id") REFERENCES "aid"("id") ON DELETE SET NULL ON UPDATE CASCADE;
