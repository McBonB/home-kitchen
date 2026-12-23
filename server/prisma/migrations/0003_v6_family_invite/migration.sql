-- v6-01：多家庭一键创建与限时邀请码加入
-- 纯增量：只加列（Kitchen.inviteExpiresAt / KitchenMember.lastActiveAt），不删不改任何旧列，存量行全部保留。

-- AlterTable：Kitchen.inviteExpiresAt（可空；老厨房为 NULL = 尚无有效邀请码，GET /kitchen/invite 时懒生成）
ALTER TABLE "Kitchen" ADD COLUMN "inviteExpiresAt" DATETIME;

-- AlterTable：KitchenMember.lastActiveAt
-- 注意：SQLite 只允许对「空表」ADD COLUMN ... DEFAULT CURRENT_TIMESTAMP（非恒量默认值），
-- 线上库已有成员行时该写法会报 "Cannot add a column with non-constant default"（P3018）。
-- 因此按 SQLite 标准做法重建表：定义与 schema.prisma 一致（NOT NULL DEFAULT CURRENT_TIMESTAMP），
-- 存量行 lastActiveAt 取各自的 joinedAt（= 排序退化为按加入时间），然后原样重建两条索引。
CREATE TABLE "new_KitchenMember" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "kitchenId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "currentRole" TEXT NOT NULL DEFAULT 'DINER',
    "coinBalance" INTEGER NOT NULL DEFAULT 0,
    "allowedPaymentTypes" TEXT NOT NULL,
    "joinedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastActiveAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "KitchenMember_kitchenId_fkey" FOREIGN KEY ("kitchenId") REFERENCES "Kitchen" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "KitchenMember_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

INSERT INTO "new_KitchenMember" ("id", "kitchenId", "userId", "currentRole", "coinBalance", "allowedPaymentTypes", "joinedAt", "lastActiveAt")
SELECT "id", "kitchenId", "userId", "currentRole", "coinBalance", "allowedPaymentTypes", "joinedAt", "joinedAt" FROM "KitchenMember";

DROP TABLE "KitchenMember";
ALTER TABLE "new_KitchenMember" RENAME TO "KitchenMember";

-- CreateIndex（与 0001_init 中的定义一致）
CREATE UNIQUE INDEX "KitchenMember_kitchenId_userId_key" ON "KitchenMember"("kitchenId", "userId");
CREATE INDEX "KitchenMember_kitchenId_currentRole_idx" ON "KitchenMember"("kitchenId", "currentRole");
