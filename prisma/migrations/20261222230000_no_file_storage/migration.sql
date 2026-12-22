-- The MVP stores no files. Nothing ever wrote to these.

-- AlterTable
ALTER TABLE "charities" DROP COLUMN "license_document_file_key",
DROP COLUMN "logo_file_key";

-- AlterTable
ALTER TABLE "indigents" DROP COLUMN "consent_document_file_key";

-- DropTable
DROP TABLE "attachments";

-- DropEnum
DROP TYPE "AttachmentOwnerType";
