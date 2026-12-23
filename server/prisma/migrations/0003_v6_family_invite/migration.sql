-- v6-01：多家庭一键创建与限时邀请码加入
-- 纯增量：只加可空列，不重建表、不动任何存量行与索引。
-- （SQLite 不允许 ADD COLUMN ... NOT NULL DEFAULT CURRENT_TIMESTAMP 这种非常量默认值，
--   存量 KitchenMember 有行时会 P3018，所以 lastActiveAt 必须可空：老成员为 NULL，排序自然落在有活跃时间的记录之后，再按 joinedAt 兜底。）

-- AlterTable：Kitchen.inviteExpiresAt（可空；老厨房为 NULL = 尚无有效邀请码，GET /kitchen/invite 时懒生成）
ALTER TABLE "Kitchen" ADD COLUMN "inviteExpiresAt" DATETIME;

-- AlterTable：KitchenMember.lastActiveAt（可空；新代码写入时总是显式给值）
ALTER TABLE "KitchenMember" ADD COLUMN "lastActiveAt" DATETIME;
