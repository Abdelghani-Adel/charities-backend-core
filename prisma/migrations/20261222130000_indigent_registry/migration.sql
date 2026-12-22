-- Name with Arabic spelling variants folded. The table is still empty, so no default is needed.
ALTER TABLE "indigents" ADD COLUMN "search_name" TEXT NOT NULL;

-- AddForeignKey
ALTER TABLE "indigent_requests" ADD CONSTRAINT "indigent_requests_submitted_by_fkey" FOREIGN KEY ("submitted_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "indigent_requests" ADD CONSTRAINT "indigent_requests_reviewed_by_fkey" FOREIGN KEY ("reviewed_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
