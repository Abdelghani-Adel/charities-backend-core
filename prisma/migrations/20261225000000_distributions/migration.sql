-- CreateEnum
CREATE TYPE "DistributionStatus" AS ENUM ('open', 'closed', 'cancelled');

-- CreateTable
CREATE TABLE "distributions" (
    "id" UUID NOT NULL,
    "charity_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "place" TEXT,
    "category_id" UUID NOT NULL,
    "value" DECIMAL(12,2) NOT NULL,
    "description" TEXT,
    "visibility" "AidVisibility" NOT NULL DEFAULT 'public',
    "stock" DECIMAL(12,2),
    "status" "DistributionStatus" NOT NULL DEFAULT 'open',
    "created_by" UUID NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "distributions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "distribution_people" (
    "distribution_id" UUID NOT NULL,
    "indigent_id" UUID NOT NULL,
    "reason" TEXT,
    "aid_id" UUID,
    "added_by" UUID NOT NULL,
    "added_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "distribution_people_pkey" PRIMARY KEY ("distribution_id","indigent_id")
);

-- CreateIndex
CREATE INDEX "distributions_charity_id_date_idx" ON "distributions"("charity_id", "date");

-- CreateIndex
CREATE UNIQUE INDEX "distribution_people_aid_id_key" ON "distribution_people"("aid_id");

-- CreateIndex
CREATE INDEX "distribution_people_indigent_id_idx" ON "distribution_people"("indigent_id");

-- AddForeignKey
ALTER TABLE "distributions" ADD CONSTRAINT "distributions_charity_id_fkey" FOREIGN KEY ("charity_id") REFERENCES "charities"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distributions" ADD CONSTRAINT "distributions_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "aid_categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distributions" ADD CONSTRAINT "distributions_created_by_fkey" FOREIGN KEY ("created_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_people" ADD CONSTRAINT "distribution_people_distribution_id_fkey" FOREIGN KEY ("distribution_id") REFERENCES "distributions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_people" ADD CONSTRAINT "distribution_people_indigent_id_fkey" FOREIGN KEY ("indigent_id") REFERENCES "indigents"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_people" ADD CONSTRAINT "distribution_people_aid_id_fkey" FOREIGN KEY ("aid_id") REFERENCES "aid"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "distribution_people" ADD CONSTRAINT "distribution_people_added_by_fkey" FOREIGN KEY ("added_by") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

