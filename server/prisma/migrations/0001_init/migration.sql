-- CreateTable
CREATE TABLE "Kitchen" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "name" TEXT NOT NULL,
    "inviteCode" TEXT,
    "isDefault" BOOLEAN NOT NULL DEFAULT false,
    "chefStatus" TEXT NOT NULL DEFAULT 'OPEN',
    "chefStatusNote" TEXT,
    "rescueDiscountMode" TEXT NOT NULL DEFAULT 'DOWNGRADE_ONE',
    "allowCoinDebt" BOOLEAN NOT NULL DEFAULT true,
    "expiryDigestHour" INTEGER NOT NULL DEFAULT 9,
    "webhookUrls" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "openid" TEXT NOT NULL,
    "nickname" TEXT,
    "avatarUrl" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
);

-- CreateTable
CREATE TABLE "KitchenMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "currentRole" TEXT NOT NULL DEFAULT 'DINER',
    "coinBalance" INTEGER NOT NULL DEFAULT 0,
    "allowedPaymentTypes" TEXT NOT NULL,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KitchenMember_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "KitchenMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Category" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slotType" TEXT NOT NULL DEFAULT 'OTHER',
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT "Category_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Dish" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "categoryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "coverUrl" TEXT,
    "cookMinutes" INTEGER NOT NULL DEFAULT 20,
    "defaultPaymentType" TEXT NOT NULL DEFAULT 'HUG',
    "defaultPrice" INTEGER NOT NULL DEFAULT 1,
    "tasteOptions" TEXT NOT NULL DEFAULT '[]',
    "orderCount" INTEGER NOT NULL DEFAULT 0,
    "avgRating" REAL NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Dish_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Dish_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "Category" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DishIngredient" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dishId" TEXT NOT NULL,
    "ingredientId" TEXT NOT NULL,
    "quantity" REAL NOT NULL DEFAULT 1,
    "isOptional" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "DishIngredient_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "Dish" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DishIngredient_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RecipeStep" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "dishId" TEXT NOT NULL,
    "stepOrder" INTEGER NOT NULL,
    "instruction" TEXT NOT NULL,
    "imageUrl" TEXT,
    CONSTRAINT "RecipeStep_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "Dish" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DishWish" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "dinerId" TEXT NOT NULL,
    "dishName" TEXT NOT NULL,
    "referenceImageUrl" TEXT,
    "bountyPaymentType" TEXT NOT NULL DEFAULT 'HUG',
    "bountyAmount" INTEGER NOT NULL DEFAULT 1,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "chefReply" TEXT,
    "convertedDishId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DishWish_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "DishWish_convertedDishId_fkey" FOREIGN KEY ("convertedDishId") REFERENCES "Dish" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Ingredient" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "unit" TEXT NOT NULL DEFAULT '份',
    "iconKey" TEXT,
    "imageUrl" TEXT,
    "storageZone" TEXT NOT NULL DEFAULT 'FRIDGE',
    "trackingMode" TEXT NOT NULL DEFAULT 'BATCH',
    "defaultShelfLifeDays" INTEGER NOT NULL DEFAULT 7,
    "expiryWarnDays" INTEGER NOT NULL DEFAULT 2,
    "stockStatus" TEXT NOT NULL DEFAULT 'SUFFICIENT',
    CONSTRAINT "Ingredient_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InventoryBatch" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "ingredientId" TEXT NOT NULL,
    "initialQty" REAL NOT NULL DEFAULT 0,
    "remainingQty" REAL NOT NULL DEFAULT 0,
    "purchasedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" DATETIME NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InventoryBatch_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InventoryBatch_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "InventoryLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "ingredientId" TEXT NOT NULL,
    "batchId" TEXT,
    "deltaQty" REAL NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL DEFAULT 'MANUAL_ADJUST',
    "orderId" TEXT,
    "operatorId" TEXT,
    "note" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "InventoryLog_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "InventoryLog_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Order" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "dinerId" TEXT NOT NULL,
    "chefId" TEXT,
    "mealType" TEXT NOT NULL DEFAULT 'DINNER',
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "note" TEXT,
    "inventoryDeducted" BOOLEAN NOT NULL DEFAULT false,
    "idempotencyKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "servedAt" DATETIME,
    CONSTRAINT "Order_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "OrderItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "orderId" TEXT NOT NULL,
    "dishId" TEXT NOT NULL,
    "dishNameSnapshot" TEXT NOT NULL,
    "paymentTypeSnapshot" TEXT NOT NULL,
    "unitPriceSnapshot" INTEGER NOT NULL DEFAULT 0,
    "isRescueSpecial" BOOLEAN NOT NULL DEFAULT false,
    "quantity" INTEGER NOT NULL DEFAULT 1,
    "tasteTags" TEXT NOT NULL DEFAULT '[]',
    "itemNote" TEXT,
    CONSTRAINT "OrderItem_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "OrderItem_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "Dish" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ShoppingItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "ingredientId" TEXT,
    "customName" TEXT,
    "unit" TEXT NOT NULL DEFAULT '份',
    "neededQty" REAL NOT NULL DEFAULT 0,
    "actualBoughtQty" REAL,
    "shelfLifeDays" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "boughtAt" DATETIME,
    CONSTRAINT "ShoppingItem_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "ShoppingItem_ingredientId_fkey" FOREIGN KEY ("ingredientId") REFERENCES "Ingredient" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "DailyCoinClaim" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "claimDate" TEXT NOT NULL,
    "amount" INTEGER NOT NULL DEFAULT 1,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "DailyCoinClaim_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CustomerBill" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "orderId" TEXT,
    "dinerId" TEXT NOT NULL,
    "creditorChefId" TEXT,
    "paymentType" TEXT NOT NULL DEFAULT 'HUG',
    "amount" INTEGER NOT NULL DEFAULT 1,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "remark" TEXT,
    "assignedByChefId" TEXT,
    "completedByChefId" TEXT,
    "completedAt" DATETIME,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CustomerBill_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "CustomerBill_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "BillConversion" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "operatorChefId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "sourceBillIds" TEXT NOT NULL DEFAULT '[]',
    "targetBillIds" TEXT NOT NULL DEFAULT '[]',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "BillConversion_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "CoinTransaction" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "delta" INTEGER NOT NULL DEFAULT 0,
    "balanceAfter" INTEGER NOT NULL DEFAULT 0,
    "reason" TEXT NOT NULL DEFAULT 'DAILY_CLAIM',
    "refId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "CoinTransaction_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "Review" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "orderId" TEXT NOT NULL,
    "dishId" TEXT NOT NULL,
    "dinerId" TEXT NOT NULL,
    "chefId" TEXT,
    "rating" INTEGER NOT NULL DEFAULT 5,
    "praiseTags" TEXT NOT NULL DEFAULT '[]',
    "comment" TEXT,
    "photoUrl" TEXT,
    "syncedToCover" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "Review_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Review_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "Review_dishId_fkey" FOREIGN KEY ("dishId") REFERENCES "Dish" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RewardItem" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "coinCost" INTEGER NOT NULL DEFAULT 1,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    CONSTRAINT "RewardItem_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "RewardRedemption" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "rewardItemId" TEXT NOT NULL,
    "dinerId" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "verifiedByChefId" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "usedAt" DATETIME,
    CONSTRAINT "RewardRedemption_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "RewardRedemption_rewardItemId_fkey" FOREIGN KEY ("rewardItemId") REFERENCES "RewardItem" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "NotificationLog" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "targetUserId" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'WEBHOOK',
    "payload" TEXT NOT NULL DEFAULT '{}',
    "status" TEXT NOT NULL DEFAULT 'SENT',
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "errorMessage" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "NotificationLog_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateIndex
CREATE UNIQUE INDEX "Kitchen_inviteCode_key" ON "Kitchen"("inviteCode");

-- CreateIndex
CREATE UNIQUE INDEX "User_openid_key" ON "User"("openid");

-- CreateIndex
CREATE INDEX "KitchenMember_kitchenId_currentRole_idx" ON "KitchenMember"("kitchenId", "currentRole");

-- CreateIndex
CREATE UNIQUE INDEX "KitchenMember_kitchenId_userId_key" ON "KitchenMember"("kitchenId", "userId");

-- CreateIndex
CREATE INDEX "Category_kitchenId_sortOrder_idx" ON "Category"("kitchenId", "sortOrder");

-- CreateIndex
CREATE UNIQUE INDEX "Category_kitchenId_name_key" ON "Category"("kitchenId", "name");

-- CreateIndex
CREATE INDEX "Dish_kitchenId_categoryId_isActive_idx" ON "Dish"("kitchenId", "categoryId", "isActive");

-- CreateIndex
CREATE INDEX "DishIngredient_ingredientId_idx" ON "DishIngredient"("ingredientId");

-- CreateIndex
CREATE UNIQUE INDEX "DishIngredient_dishId_ingredientId_key" ON "DishIngredient"("dishId", "ingredientId");

-- CreateIndex
CREATE UNIQUE INDEX "RecipeStep_dishId_stepOrder_key" ON "RecipeStep"("dishId", "stepOrder");

-- CreateIndex
CREATE INDEX "DishWish_kitchenId_status_idx" ON "DishWish"("kitchenId", "status");

-- CreateIndex
CREATE INDEX "DishWish_kitchenId_dinerId_idx" ON "DishWish"("kitchenId", "dinerId");

-- CreateIndex
CREATE INDEX "Ingredient_kitchenId_storageZone_idx" ON "Ingredient"("kitchenId", "storageZone");

-- CreateIndex
CREATE UNIQUE INDEX "Ingredient_kitchenId_name_key" ON "Ingredient"("kitchenId", "name");

-- CreateIndex
CREATE INDEX "InventoryBatch_kitchenId_ingredientId_status_expiresAt_idx" ON "InventoryBatch"("kitchenId", "ingredientId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "InventoryLog_kitchenId_ingredientId_createdAt_idx" ON "InventoryLog"("kitchenId", "ingredientId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Order_idempotencyKey_key" ON "Order"("idempotencyKey");

-- CreateIndex
CREATE INDEX "Order_kitchenId_status_createdAt_idx" ON "Order"("kitchenId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "Order_kitchenId_dinerId_idx" ON "Order"("kitchenId", "dinerId");

-- CreateIndex
CREATE INDEX "Order_kitchenId_chefId_idx" ON "Order"("kitchenId", "chefId");

-- CreateIndex
CREATE INDEX "OrderItem_orderId_idx" ON "OrderItem"("orderId");

-- CreateIndex
CREATE INDEX "ShoppingItem_kitchenId_status_idx" ON "ShoppingItem"("kitchenId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "DailyCoinClaim_kitchenId_userId_claimDate_key" ON "DailyCoinClaim"("kitchenId", "userId", "claimDate");

-- CreateIndex
CREATE INDEX "CustomerBill_kitchenId_dinerId_creditorChefId_status_idx" ON "CustomerBill"("kitchenId", "dinerId", "creditorChefId", "status");

-- CreateIndex
CREATE INDEX "CustomerBill_kitchenId_orderId_idx" ON "CustomerBill"("kitchenId", "orderId");

-- CreateIndex
CREATE INDEX "BillConversion_kitchenId_operatorChefId_createdAt_idx" ON "BillConversion"("kitchenId", "operatorChefId", "createdAt");

-- CreateIndex
CREATE INDEX "CoinTransaction_kitchenId_userId_createdAt_idx" ON "CoinTransaction"("kitchenId", "userId", "createdAt");

-- CreateIndex
CREATE INDEX "Review_kitchenId_orderId_idx" ON "Review"("kitchenId", "orderId");

-- CreateIndex
CREATE INDEX "Review_kitchenId_dinerId_createdAt_idx" ON "Review"("kitchenId", "dinerId", "createdAt");

-- CreateIndex
CREATE INDEX "Review_kitchenId_chefId_idx" ON "Review"("kitchenId", "chefId");

-- CreateIndex
CREATE INDEX "RewardItem_kitchenId_isActive_idx" ON "RewardItem"("kitchenId", "isActive");

-- CreateIndex
CREATE INDEX "RewardRedemption_kitchenId_dinerId_status_idx" ON "RewardRedemption"("kitchenId", "dinerId", "status");

-- CreateIndex
CREATE INDEX "NotificationLog_kitchenId_eventType_createdAt_idx" ON "NotificationLog"("kitchenId", "eventType", "createdAt");

