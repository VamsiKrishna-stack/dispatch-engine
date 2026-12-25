-- CreateTable
CREATE TABLE "riders" (
    "rider_id" UUID NOT NULL,
    "capacity" INTEGER NOT NULL DEFAULT 2,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "riders_pkey" PRIMARY KEY ("rider_id")
);

-- AlterTable
ALTER TABLE "orders"
ADD COLUMN "rider_id" UUID;

-- CreateIndex
CREATE INDEX "orders_rider_id_status_idx" ON "orders"("rider_id", "status");

-- AddForeignKey
ALTER TABLE "orders"
ADD CONSTRAINT "orders_rider_id_fkey"
FOREIGN KEY ("rider_id") REFERENCES "riders"("rider_id")
ON DELETE SET NULL ON UPDATE CASCADE;
