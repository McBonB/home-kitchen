// 72 个常见家庭食材内置图标字典（设计规格 §2.3 / §4「食材图标元信息」）。
// 单一真相源在仓库根 shared/，miniprogram/shared/ 是字节级镜像（scripts/sync-shared.mjs）。
// 图标资产：miniprogram/assets/ingredients/<iconKey>.svg（由 scripts/gen-ingredient-icons.mjs 生成）。

export const INGREDIENT_ICON_CATEGORIES = ['VEGETABLE', 'PROTEIN', 'STAPLE', 'DAIRY', 'SEASONING'] as const;
export type IngredientIconCategory = (typeof INGREDIENT_ICON_CATEGORIES)[number];

export interface IngredientIconPreset {
  /** 唯一、稳定；同时是资产文件名 */
  iconKey: string;
  name: string;
  category: IngredientIconCategory;
  /** 名称匹配关键词（小写、无空格） */
  keywords: string[];
  /** 小程序包内绝对路径 */
  assetPath: string;
}

export const INGREDIENT_ICON_COUNT = 72;

/** 图标资产目录前缀（小程序包内）；同一目录下只允许恰好 72 个图标文件。 */
export const INGREDIENT_ICON_DIR = '/assets/ingredients';
export const DISH_DEFAULT_COVER_DIR = '/assets/dishes';
export const STORAGE_ZONE_DEFAULT_COVER_DIR = '/assets/storage-zones';

export function ingredientIconAssetPath(iconKey: string): string {
  return `${INGREDIENT_ICON_DIR}/${iconKey}.svg`;
}

const preset = (iconKey: string, name: string, category: IngredientIconCategory, keywords: string[]): IngredientIconPreset => ({
  iconKey,
  name,
  category,
  keywords: keywords.map((k) => k.trim().toLowerCase()).filter(Boolean),
  assetPath: ingredientIconAssetPath(iconKey),
});

export const INGREDIENT_ICONS: readonly IngredientIconPreset[] = [
  // ---------- 蔬菜 25 ----------
  preset('tomato', '番茄', 'VEGETABLE', ['番茄', '西红柿', '圣女果', '柿子']),
  preset('potato', '土豆', 'VEGETABLE', ['土豆', '马铃薯', '洋芋', '薯仔']),
  preset('carrot', '胡萝卜', 'VEGETABLE', ['胡萝卜', '红萝卜']),
  preset('onion', '洋葱', 'VEGETABLE', ['洋葱', '葱头', '圆葱']),
  preset('garlic', '大蒜', 'VEGETABLE', ['大蒜', '蒜', '蒜头', '蒜瓣', '蒜米']),
  preset('ginger', '生姜', 'VEGETABLE', ['生姜', '姜', '老姜', '嫩姜', '仔姜']),
  preset('scallion', '小葱', 'VEGETABLE', ['小葱', '葱', '香葱', '大葱']),
  preset('cucumber', '黄瓜', 'VEGETABLE', ['黄瓜', '青瓜', '胡瓜']),
  preset('cabbage', '卷心菜', 'VEGETABLE', ['卷心菜', '包菜', '圆白菜', '大头菜', '洋白菜', '包心菜', '甘蓝']),
  preset('chinese-cabbage', '大白菜', 'VEGETABLE', ['白菜', '大白菜', '娃娃菜', '青菜', '小白菜', '上海青', '油菜', '菜心']),
  preset('broccoli', '西兰花', 'VEGETABLE', ['西兰花', '西蓝花', '绿花菜', '花椰菜', '菜花', '花菜']),
  preset('lettuce', '生菜', 'VEGETABLE', ['生菜', '莴苣', '罗马菜', '油麦菜']),
  preset('spinach', '菠菜', 'VEGETABLE', ['菠菜', '菠菜苗', '木耳菜']),
  preset('eggplant', '茄子', 'VEGETABLE', ['茄子']),
  preset('pepper', '青椒', 'VEGETABLE', ['青椒', '辣椒', '彩椒', '尖椒', '甜椒', '柿子椒', '灯笼椒', '小米辣', '杭椒', '线椒', '虎皮椒', '红辣椒', '青辣椒', '干辣椒', '黄椒']),
  preset('mushroom', '香菇', 'VEGETABLE', ['香菇', '蘑菇', '口蘑', '金针菇', '杏鲍菇', '蟹味菇', '白玉菇', '平菇', '鲜菇', '菌菇']),
  preset('winter-melon', '冬瓜', 'VEGETABLE', ['冬瓜']),
  preset('radish', '白萝卜', 'VEGETABLE', ['萝卜', '白萝卜', '水萝卜', '青萝卜', '心里美']),
  preset('pumpkin', '南瓜', 'VEGETABLE', ['南瓜', '贝贝瓜', '金瓜']),
  preset('corn', '玉米', 'VEGETABLE', ['玉米', '苞米', '甜玉米', '糯玉米', '玉米粒', '粟米']),
  preset('beans', '豆角', 'VEGETABLE', ['豆角', '四季豆', '芸豆', '长豆', '豇豆', '扁豆', '荷兰豆', '甜豆', '豆荚', '毛豆', '豌豆', '青豆']),
  preset('leek', '韭菜', 'VEGETABLE', ['韭菜', '韭黄', '韭菜苔']),
  preset('coriander', '香菜', 'VEGETABLE', ['香菜', '芫荽', '欧芹']),
  preset('celery', '芹菜', 'VEGETABLE', ['芹菜', '西芹', '药芹', '水芹', '香芹']),

  // ---------- 肉禽蛋海鲜 16 ----------
  preset('pork', '猪肉', 'PROTEIN', ['猪肉', '五花肉', '五花', '里脊', '瘦肉', '肥肉', '前腿肉', '后腿肉', '梅花肉', '猪蹄', '肘子', '肉末', '肉馅', '肉丝', '肉片', '猪皮', '猪油']),
  preset('ribs', '排骨', 'PROTEIN', ['排骨', '肋排', '小排', '大排', '仔排', '猪排', '龙骨', '腔骨', '脊骨', '筒骨', '棒骨']),
  preset('beef', '牛肉', 'PROTEIN', ['牛肉', '牛腩', '牛排', '牛腱', '牛柳', '牛霖', '肥牛', '牛舌', '牛肉粒', '牛肉片', '牛肉丝', '牛骨', '牛尾']),
  preset('chicken', '鸡肉', 'PROTEIN', ['鸡肉', '鸡腿', '鸡翅', '鸡胸', '鸡爪', '鸡翅根', '鸡翅中', '三黄鸡', '土鸡', '童子鸡', '整鸡', '鸡块', '鸡丁', '鸡丝', '鸡架', '乌鸡', '鸡柳']),
  preset('lamb', '羊肉', 'PROTEIN', ['羊肉', '羊排', '羊腿', '羊蝎子', '肥羊', '羊杂']),
  preset('egg', '鸡蛋', 'PROTEIN', ['鸡蛋', '蛋', '土鸡蛋', '柴鸡蛋', '鹌鹑蛋', '鸽蛋', '蛋清', '蛋白', '蛋黄', '蛋液']),
  preset('shrimp', '虾', 'PROTEIN', ['虾', '虾仁', '大虾', '基围虾', '明虾', '对虾', '虾滑', '龙虾', '小龙虾', '皮皮虾', '虾球', '海虾', '河虾', '九节虾', '虾尾']),
  preset('fish', '鱼', 'PROTEIN', ['鱼', '鱼肉', '鲈鱼', '鲫鱼', '带鱼', '草鱼', '鲤鱼', '黑鱼', '黄鱼', '鲅鱼', '三文鱼', '鳕鱼', '鲳鱼', '多宝鱼', '鱼头', '鱼片', '鱼排', '鱼块', '龙利鱼', '罗非鱼', '鲑鱼', '金枪鱼', '鱼骨', '鱼尾', '石斑鱼']),
  preset('crab', '蟹', 'PROTEIN', ['蟹', '螃蟹', '大闸蟹', '梭子蟹', '蟹钳', '蟹肉', '帝王蟹', '面包蟹']),
  preset('squid', '鱿鱼', 'PROTEIN', ['鱿鱼', '墨鱼', '乌贼', '章鱼', '八爪鱼', '笔管鱼', '鱿鱼须', '鱿鱼圈']),
  preset('shellfish', '贝类', 'PROTEIN', ['蛤蜊', '花甲', '花蛤', '文蛤', '蛏子', '扇贝', '生蚝', '牡蛎', '海虹', '青口', '带子', '北极贝', '鸟贝', '鲍鱼', '田螺', '螺蛳', '螺', '蚬子', '鲍']),
  preset('bacon', '培根', 'PROTEIN', ['培根', '腊肉', '火腿', '咸肉', '叉烧', '午餐肉', '肉肠', '火腿片', '风干肉', '腊肠']),
  preset('sausage', '香肠', 'PROTEIN', ['香肠', '火腿肠', '脆皮肠', '热狗肠', '腊肠', '蒜肠', '川味肠', '烤肠', '鸡肉肠', '玉米肠']),
  preset('duck', '鸭肉', 'PROTEIN', ['鸭肉', '鸭腿', '鸭翅', '鸭脖', '鸭胸', '半片鸭', '烤鸭', '鸭架', '鸭掌', '鸭胗', '鸭舌', '板鸭', '鸭腿']),
  preset('lotus-root', '莲藕', 'VEGETABLE', ['莲藕', '藕', '藕片', '藕带', '藕丁']),
  preset('meatball', '肉丸', 'PROTEIN', ['肉丸', '鱼丸', '牛肉丸', '虾丸', '贡丸', '撒尿牛丸', '狮子头', '墨鱼丸', '鸡肉丸']),

  // ---------- 主食豆制品 11 ----------
  preset('rice', '大米', 'STAPLE', ['大米', '米饭', '稻米', '香米', '粳米', '籼米', '糯米', '米', '糙米', '胚芽米', '泰国香米', '东北大米', '大米饭', '剩饭', '黑米', '小米', '薏米']),
  preset('noodles', '面条', 'STAPLE', ['面条', '挂面', '面', '拉面', '刀削面', '手擀面', '碱面', '乌冬面', '荞麦面', '意面', '意大利面', '方便面', '河粉', '米线', '宽面', '细面', '龙须面', '面饼', '碱水']),
  preset('flour', '面粉', 'STAPLE', ['面粉', '小麦粉', '高筋粉', '低筋粉', '中筋粉', '全麦粉', '面包粉', '饺子粉', '澄粉', '糯米粉', '粘米粉', '自发粉']),
  preset('bread', '面包', 'STAPLE', ['面包', '吐司', 'toast', '法棍', '餐包', '汉堡胚', '全麦面包', '贝果', '面包片', '馒头片']),
  preset('steamed-bun', '馒头', 'STAPLE', ['馒头', '包子', '花卷', '烧麦', '烧卖', '奶黄包', '豆沙包', '小笼包', '馒头片', '银丝卷']),
  preset('tofu', '豆腐', 'STAPLE', ['豆腐', '嫩豆腐', '老豆腐', '内酯豆腐', '北豆腐', '南豆腐', '豆腐脑', '豆花', '日本豆腐', '豆腐块', '玉子豆腐']),
  preset('dried-tofu', '豆干', 'STAPLE', ['豆干', '香干', '豆皮', '千张', '百叶', '干豆腐', '豆腐干', '豆腐皮', '素鸡']),
  preset('tofu-skin', '腐竹', 'STAPLE', ['腐竹', '油豆皮', '豆腐衣', '豆筋', '支竹', '腐皮', '响铃', '油皮']),
  preset('vermicelli', '粉丝', 'STAPLE', ['粉丝', '米粉', '红薯粉', '粉条', '宽粉', '土豆粉', '蕨根粉', '魔芋', '魔芋丝', '粉皮', '西米', '芋粉', '凉粉', '寒天']),
  preset('sweet-potato', '红薯', 'STAPLE', ['红薯', '地瓜', '紫薯', '番薯', '山芋', '白薯', '红苕', '红薯片']),
  preset('cola', '可乐', 'STAPLE', ['可乐', 'cola', '汽水', '雪碧', '芬达', '苏打水', '气泡水', '碳酸饮料', '饮料', '果汁', '啤酒', '奶茶', '咖啡', '茶', '橙汁', '可乐鸡翅酱']),

  // ---------- 乳品烘焙 8 ----------
  preset('milk', '牛奶', 'DAIRY', ['牛奶', '鲜奶', '纯牛奶', '全脂奶', '脱脂奶', '低脂奶', '奶粉', '水牛奶', '奶', '早餐奶', '舒化奶', 'A2']),
  preset('yogurt', '酸奶', 'DAIRY', ['酸奶', '酸乳', '老酸奶', '希腊酸奶', '酸奶块', '乳酸菌', '开菲尔']),
  preset('cheese', '奶酪', 'DAIRY', ['奶酪', '芝士', '起司', '马苏里拉', '车打', '切达', '奶油芝士', '黄油芝士', '帕玛森', '奶酪片', '奶酪棒']),
  preset('butter', '黄油', 'DAIRY', ['黄油', '牛油', '无盐黄油', '有盐黄油', '发酵黄油', '黄油块']),
  preset('cream', '奶油', 'DAIRY', ['奶油', '淡奶油', '稀奶油', '鲜奶油', '打发奶油', '喷射奶油', '厚奶油', 'heavy', '忌廉']),
  preset('icecream', '冰淇淋', 'DAIRY', ['冰淇淋', '冰激凌', '雪糕', '冰棒', '冰棍', '甜筒', '雪泥', '冰球', 'gelato']),
  preset('cake', '蛋糕', 'DAIRY', ['蛋糕', '戚风', '慕斯', '芝士蛋糕', '磅蛋糕', '玛芬', '纸杯蛋糕', '铜锣烧', '提拉米苏', '蛋糕胚', '华夫', '松饼', '泡芙']),
  preset('honey', '蜂蜜', 'DAIRY', ['蜂蜜', '蜜', '蜂蜜柚子', '槐花蜜', '百花蜜', '枣花蜜', '糖浆', '枫糖', '麦芽糖', '炼乳', '果酱']),

  // ---------- 基础调料 / 干货 14 ----------
  preset('salt', '盐', 'SEASONING', ['盐', '食盐', '海盐', '精盐', '低钠盐', '粗盐', '岩盐', '椒盐', '盐巴', '竹盐']),
  preset('sugar', '糖', 'SEASONING', ['糖', '白糖', '冰糖', '红糖', '砂糖', '绵白糖', '黄糖', '黑糖', '方糖', '糖粉', '椰糖', '木糖醇', '代糖', '果糖', '蔗糖']),
  preset('soy-sauce', '酱油', 'SEASONING', ['酱油', '生抽', '老抽', '豉油', '蒸鱼豉油', '味极鲜', '酱油膏', '薄盐生抽', '海鲜酱油', '酿造酱油', '一级生抽']),
  preset('vinegar', '醋', 'SEASONING', ['醋', '陈醋', '米醋', '香醋', '白醋', '苹果醋', '镇江醋', '山西醋', '酿造醋', '醋精', '寿司醋', '黑醋', 'balsamico']),
  preset('cooking-oil', '食用油', 'SEASONING', ['食用油', '油', '花生油', '橄榄油', '菜籽油', '玉米油', '葵花籽油', '大豆油', '调和油', '山茶油', '茶油', '亚麻籽油', '椰子油', '牛油果油', '猪油', '黄油']),
  preset('oyster-sauce', '蚝油', 'SEASONING', ['蚝油', '海鲜酱', '鲍鱼汁', '叉烧酱', '照烧酱', '排骨酱', '酱汁']),
  preset('sesame-oil', '香油', 'SEASONING', ['香油', '芝麻油', '麻油', '胡麻油', '亚麻油', '紫苏油', '核桃油', '辣椒油']),
  preset('chili-sauce', '辣椒酱', 'SEASONING', ['辣椒酱', '豆瓣酱', '老干妈', '剁椒', '辣酱', '蒜蓉酱', '黄豆酱', '甜面酱', '面酱', '豆瓣', '韩式辣酱', 'tabasco', '是拉差', 'sriracha', '烧椒酱', '酸辣酱', '芥末酱', '番茄辣椒酱']),
  preset('pepper-powder', '胡椒', 'SEASONING', ['胡椒', '胡椒粉', '花椒', '黑胡椒', '白胡椒', '麻椒', '藤椒', '花椒粉', '胡椒粒', '五香粉', '孜然', '辣椒粉', '辣椒面', '咖喱粉', '十三香', '桂皮粉', '芥末', '咖喱']),
  preset('spice', '香料', 'SEASONING', ['八角', '桂皮', '香叶', '丁香', '茴香', '小茴香', '草果', '干辣椒段', '陈皮', '豆蔻', '肉蔻', '香料', '卤料', '火锅底料', '咖喱块', '月桂叶', '罗汉果', '芥末籽', '花椒粒', '香辛料']),
  preset('wood-ear', '木耳', 'SEASONING', ['木耳', '银耳', '黑木耳', '干木耳', '干香菇', '干蘑菇', '茶树菇', '榛蘑', '竹荪', '猴头菇', '菌干', '云耳', '雪耳', '地瓜粉']),
  preset('seaweed', '紫菜', 'SEASONING', ['紫菜', '海带', '海苔', '裙带菜', '昆布', '海藻', '龙须菜', '石花菜', '海白菜', '海带丝', '海带结']),
  preset('cooking-wine', '料酒', 'SEASONING', ['料酒', '黄酒', '米酒', '白酒', '啤酒', '红酒', '清酒', '花雕', '绍兴酒', '味淋', 'mirin', '醪糟', '酒酿', '酒']),
];

export const INGREDIENT_ICON_KEYS: readonly string[] = INGREDIENT_ICONS.map((i) => i.iconKey);
const ICON_KEY_SET = new Set<string>(INGREDIENT_ICON_KEYS);

export function isIngredientIconKey(v: unknown): v is string {
  return typeof v === 'string' && ICON_KEY_SET.has(v);
}

export function getIngredientIcon(iconKey: string | null | undefined): IngredientIconPreset | null {
  if (!iconKey) return null;
  return INGREDIENT_ICONS.find((i) => i.iconKey === iconKey) ?? null;
}

/** 归一化食材名：去空白、转小写、去常见修饰词前缀与计量单位后缀，便于匹配。 */
export function normalizeIngredientName(name: string): string {
  let s = (name ?? '')
    .toLowerCase()
    .replace(/\s+/g, '')
    .replace(/[()（）\[\]【】,，。、·\-_/]/g, '');
  // 去掉常见修饰词与量词前缀（可叠加出现，如「新鲜 有机 西红柿」）
  s = s.replace(/^(新鲜|有机|散装|袋装|盒装|瓶装|罐装|进口|国产|优质|特级|一级|现剥|现切|切片|切块|切好)+/, '');
  // 只剥「数字 + 纯计量单位」后缀（「鸡蛋 3个」「可乐 1瓶」「盐 500克」）。构成实词的字如「面包」「面条」「粉条」
  // 的「包 / 条」绝不剥，否则「面包」「面条」都会被归一成单字「面」而错配。
  s = s.replace(/\d+(\.\d+)?(份|个|只|斤|克|千克|公斤|毫升|升|罐|袋|盒|瓶)?$/, '');
  return s;
}

/** 归一化后只含单个汉字「面」「粉」这类泛字时不做包含匹配：它们既不是具体食材，也最容易造成错配（淀粉→粉丝、面包→面条）。 */
const AMBIGUOUS_SINGLE_CHAR_KEYWORDS = new Set(['面', '粉']);

/** 归一化后只剩单个拉丁字母的关键词（如牛奶的「A2」剥掉结尾数字后成了「a」）绝不参与包含匹配：
 *  「维生素A」「bacon」都含字母 a，否则会被错配成牛奶。单个汉字（鱼 / 虾 / 蛋）仍是合法兜底词。 */
function isGenericKeyword(kw: string): boolean {
  return kw.length < 2 && !/[\u4e00-\u9fff]/.test(kw);
}

/**
 * 按名称自动匹配内置图标（严格单向、越来越宽松）：
 * 1) 归一化后与图标中文名完全相同 → 直接命中；
 * 2) 与某个关键词完全相同 → 命中（如「西红柿」→ tomato）；
 * 3) 名称包含的最长关键词（长度 ≥ 2，越长越具体，如「五花肉」>「猪肉」）；
 * 4) 最后才允许单个汉字关键词兜底（如「鲷鱼」→ 鱼），但「面」「粉」这类泛字与归一化后只剩单个拉丁字母的
 *    关键词（「A2」→「a」）永不参与。
 * 命中不了返回 null（调用方应走分区默认图，绝不留白）。
 */
export function matchIngredientIcon(name: string): IngredientIconPreset | null {
  const n = normalizeIngredientName(name);
  if (!n) return null;
  const exact = INGREDIENT_ICONS.find((i) => normalizeIngredientName(i.name) === n);
  if (exact) return exact;
  const byKeyword = INGREDIENT_ICONS.find((i) => i.keywords.some((k) => normalizeIngredientName(k) === n));
  if (byKeyword) return byKeyword;
  let best: { icon: IngredientIconPreset; len: number } | null = null;
  let bestSingle: IngredientIconPreset | null = null;
  for (const icon of INGREDIENT_ICONS) {
    for (const k of icon.keywords) {
      const kw = normalizeIngredientName(k);
      if (!kw || !n.includes(kw) || isGenericKeyword(kw)) continue;
      if (kw.length >= 2) {
        if (!best || kw.length > best.len) best = { icon, len: kw.length };
      } else if (!AMBIGUOUS_SINGLE_CHAR_KEYWORDS.has(kw) && !bestSingle) {
        bestSingle = icon;
      }
    }
  }
  return best ? best.icon : bestSingle;
}

/** 校验 iconKey 是否是 72 个内置图标之一；非法或空返回 null。 */
export function sanitizeIngredientIconKey(iconKey: string | null | undefined): string | null {
  return isIngredientIconKey(iconKey) ? iconKey : null;
}

// ---------- 默认占位图（杜绝留白与裂图） ----------

export type SlotTypeLike = string;

/** 按 Category.slotType 给出默认菜品占位图路径。 */
export function getDefaultDishCover(slotType: string | null | undefined): string {
  const key = (slotType ?? '').toString().toUpperCase();
  const allowed = ['MEAT', 'VEGGIE', 'SOUP', 'STAPLE', 'DRINK', 'OTHER'];
  return `${DISH_DEFAULT_COVER_DIR}/default-${allowed.includes(key) ? key.toLowerCase() : 'other'}.svg`;
}

/** 按 Ingredient.storageZone 给出默认食材兜底图路径（iconKey 与 imageUrl 都缺时用）。 */
export function getDefaultIngredientCover(storageZone: string | null | undefined): string {
  const key = (storageZone ?? '').toString().toUpperCase();
  const allowed = ['FRIDGE', 'FREEZER', 'PANTRY', 'SEASONING'];
  return `${STORAGE_ZONE_DEFAULT_COVER_DIR}/default-${allowed.includes(key) ? key.toLowerCase() : 'pantry'}.svg`;
}
