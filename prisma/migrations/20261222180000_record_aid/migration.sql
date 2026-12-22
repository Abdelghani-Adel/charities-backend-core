-- AlterTable
ALTER TABLE "aid" ADD COLUMN "notes" TEXT;

-- AddForeignKey
ALTER TABLE "aid" ADD CONSTRAINT "aid_recorded_by_fkey" FOREIGN KEY ("recorded_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
