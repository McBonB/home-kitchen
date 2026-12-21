-- v5-01：InventoryBatch.tidiedAt（冰箱自然日一键整理）+ 出去吃 3 表（Restaurant / RestaurantDish / DiningOutRecord）

-- AlterTable：老批次 tidiedAt 一律 NULL；仍 ACTIVE 的不受影响，历史 EXPIRED_DESTROYED 的会被列为「待整理」（符合预期：提醒用户清一次）
ALTER TABLE "InventoryBatch" ADD COLUMN "tidiedAt" DATETIME;

-- CreateIndex
CREATE INDEX "InventoryBatch_kitchenId_status_tidiedAt_expiresAt_idx" ON "InventoryBatch"("kitchenId", "status", "tidiedAt", "expiresAt");

-- CreateTable
CREATE TABLE "Restaurant" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "cuisine" TEXT NOT NULL DEFAULT '其他',
    "area" TEXT,
    "avgPriceYuan" INTEGER,
    "rating" INTEGER NOT NULL DEFAULT 5,
    "isFavorite" BOOLEAN NOT NULL DEFAULT false,
    "coverUrl" TEXT,
    "note" TEXT,
    "createdByUserId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,

    CONSTRAINT "Restaurant_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RestaurantDish" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameLower" TEXT NOT NULL,
    "isMustOrder" BOOLEAN NOT NULL DEFAULT true,
    "priceYuan" INTEGER,
    "note" TEXT,
    "photoUrl" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RestaurantDish_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RestaurantDish_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DiningOutRecord" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "restaurantId" TEXT NOT NULL,
    "visitDate" TEXT NOT NULL,
    "orderedDishes" TEXT NOT NULL DEFAULT '[]',
    "costCents" INTEGER,
    "payerUserId" TEXT,
    "note" TEXT,
    "photoUrl" TEXT,
    "createdByUserId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DiningOutRecord_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DiningOutRecord_restaurantId_fkey" FOREIGN KEY ("restaurantId") REFERENCES "Restaurant" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Restaurant_kitchenId_name_key" ON "Restaurant"("kitchenId", "name");

-- CreateIndex
CREATE INDEX "Restaurant_kitchenId_isFavorite_rating_idx" ON "Restaurant"("kitchenId", "isFavorite", "rating");

-- CreateIndex
CREATE INDEX "Restaurant_kitchenId_cuisine_idx" ON "Restaurant"("kitchenId", "cuisine");

-- CreateIndex
CREATE UNIQUE INDEX "RestaurantDish_restaurantId_nameLower_key" ON "RestaurantDish"("restaurantId", "nameLower");

-- CreateIndex
CREATE INDEX "RestaurantDish_kitchenId_nameLower_idx" ON "RestaurantDish"("kitchenId", "nameLower");

-- CreateIndex
CREATE INDEX "RestaurantDish_restaurantId_sortOrder_idx" ON "RestaurantDish"("restaurantId", "sortOrder");

-- CreateIndex
CREATE INDEX "DiningOutRecord_kitchenId_visitDate_idx" ON "DiningOutRecord"("kitchenId", "visitDate");

-- CreateIndex
CREATE INDEX "DiningOutRecord_kitchenId_restaurantId_visitDate_idx" ON "DiningOutRecord"("kitchenId", "restaurantId", "visitDate");
