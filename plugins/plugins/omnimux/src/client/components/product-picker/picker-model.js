/**
 * 产品选择器逻辑模型
 * 遵循系统产品形态标准：分类严格限定为实体商品 (physical) 与数字产品 (digital)。
 */
import { resolveThumbnails } from '@omnimux/client-shared/picker-cards/product-thumbnails';

export { resolveThumbnails };

export const PRODUCT_CATEGORIES = Object.freeze([
  { id: 'all', key: 'productPicker.cat.all', defaultLabel: '全部', icon: 'grid' },
  { id: 'physical', key: 'productPicker.cat.physical', defaultLabel: '实体商品', icon: 'box' },
  { id: 'digital', key: 'productPicker.cat.digital', defaultLabel: '数字产品', icon: 'file' },
]);

/**
 * 兼容旧导出
 */
export const BASE_CATEGORIES = PRODUCT_CATEGORIES;

/**
 * 格式化价格
 * @param {string | number | undefined | null} price
 * @returns {string}
 */
export function formatPrice(price) {
  if (price === undefined || price === null || price === '') return '';
  const str = String(price).trim();
  if (str.startsWith('¥') || str.startsWith('$') || str.startsWith('€')) return str;
  return `¥${str}`;
}

/**
 * 计算各核心分类下的商品数量
 * @param {any[]} products
 * @returns {Record<string, number>}
 */
export function computeCategoryCounts(products = []) {
  const counts = { all: 0, physical: 0, digital: 0 };
  if (!Array.isArray(products)) return counts;

  counts.all = products.length;
  for (const p of products) {
    if (p.kind === 'digital') {
      counts.digital += 1;
    } else {
      counts.physical += 1;
    }
  }
  return counts;
}

/**
 * 提取核心可用分类（固定为全部、实体商品、数字产品，杜绝业务标签污染一级分类）
 * @param {any[]} products
 * @returns {{ id: string, label: string, key: string, icon: string, count: number }[]}
 */
export function collectCategories(products = []) {
  const counts = computeCategoryCounts(products);
  return PRODUCT_CATEGORIES.map((c) => ({
    id: c.id,
    label: c.defaultLabel,
    key: c.key,
    icon: c.icon,
    count: counts[c.id] ?? 0,
  }));
}

/**
 * 过滤与搜索商品
 * @param {any[]} products
 * @param {{ category?: string, query?: string }} filter
 * @returns {any[]}
 */
export function filterProducts(products = [], { category = 'all', query = '' } = {}) {
  const cleanQuery = query.trim().toLowerCase();

  return products.filter((p) => {
    // 1. 核心分类匹配 (all / physical / digital)
    if (category && category !== 'all') {
      const isDigital = p.kind === 'digital';
      if (category === 'digital' && !isDigital) return false;
      if (category === 'physical' && isDigital) return false;
    }

    // 2. 关键词匹配 (匹配名称、描述、SKU、品牌、卖点以及商品的自定义标签)
    if (cleanQuery) {
      const name = String(p.name || '').toLowerCase();
      const desc = String(p.description || '').toLowerCase();
      const sku = String(p.sku || '').toLowerCase();
      const brand = String(p.brand || '').toLowerCase();
      const categoriesText = Array.isArray(p.categories) ? p.categories.join(' ').toLowerCase() : '';
      const sellingPoints = Array.isArray(p.selling_points)
        ? p.selling_points.join(' ').toLowerCase()
        : String(p.selling_points || '').toLowerCase();

      const matched =
        name.includes(cleanQuery) ||
        desc.includes(cleanQuery) ||
        sku.includes(cleanQuery) ||
        brand.includes(cleanQuery) ||
        categoriesText.includes(cleanQuery) ||
        sellingPoints.includes(cleanQuery);

      if (!matched) return false;
    }

    return true;
  });
}

/** 默认 zh-CN 完整兜底文案字典 */
export const DEFAULT_STRINGS = Object.freeze({
  'productPicker.title': '从商品库选择',
  'productPicker.cancel': '取消',
  'productPicker.confirm': '选择',
  'productPicker.searchPlaceholder': '搜索商品名称、描述、SKU、标签…',
  'productPicker.categories': '商品分类',
  'productPicker.cat.all': '全部',
  'productPicker.cat.physical': '实体商品',
  'productPicker.cat.digital': '数字产品',
  'productPicker.loading': '正在加载商品库…',
  'productPicker.empty': '暂无商品。请先在商品库中添加商品后再选择。',
  'productPicker.emptySearch': '未找到匹配的商品',
  'productPicker.goLibrary': '前往商品库',
  'productPicker.libraryTab': '商品库',
  'productPicker.selectedMeta': '已选择：',
  'productPicker.unselectedHint': '请选择一件商品',
  'productPicker.useCustom': '使用自定义商品："{name}"',
  'productPicker.createCard': '新建商品',
  'productPicker.createCardDesc': '粘贴商品链接自动解析',
  'productPicker.create.title': '通过链接添加商品',
  'productPicker.create.hint': '粘贴商品或品牌落地页链接，系统会自动解析并保存到商品库。',
  'productPicker.create.linkLabel': '商品链接',
  'productPicker.create.placeholder': 'https://… 粘贴商品链接',
  'productPicker.create.submit': '解析链接',
  'productPicker.create.loading': '正在解析链接…',
  'productPicker.create.loadingShort': '解析中',
  'productPicker.create.manualBefore': '或 ',
  'productPicker.create.manualEm': '手动创建',
  'productPicker.create.invalidUrl': '请输入有效的网页链接',
  'productPicker.create.failed': '创建失败，请检查链接后重试',
  'productPicker.create.empty': '未能提取到有效商品信息，请检查链接后重试',
  'productPicker.import.importing': '正在导入…',
  'productPicker.import.failed': '导入失败',
  'productPicker.import.retry': '重试',
  'productPicker.import.delete': '删除',
});

export const DEFAULT_STRINGS_EN = Object.freeze({
  'productPicker.title': 'Select product',
  'productPicker.cancel': 'Cancel',
  'productPicker.confirm': 'Select',
  'productPicker.searchPlaceholder': 'Search name, description, SKU, tags…',
  'productPicker.categories': 'Categories',
  'productPicker.cat.all': 'All',
  'productPicker.cat.physical': 'Physical',
  'productPicker.cat.digital': 'Digital',
  'productPicker.loading': 'Loading products…',
  'productPicker.empty': 'No products yet. Add products to your library first.',
  'productPicker.emptySearch': 'No matching products',
  'productPicker.goLibrary': 'Open products',
  'productPicker.libraryTab': 'Products',
  'productPicker.selectedMeta': 'Selected: ',
  'productPicker.unselectedHint': 'Select a product',
  'productPicker.useCustom': 'Use custom product: "{name}"',
  'productPicker.createCard': 'New product',
  'productPicker.createCardDesc': 'Paste link to extract details',
  'productPicker.create.title': 'Add product from link',
  'productPicker.create.hint': 'Paste a product page URL to extract details automatically.',
  'productPicker.create.linkLabel': 'Product URL',
  'productPicker.create.placeholder': 'https://… Paste product link',
  'productPicker.create.submit': 'Analyze link',
  'productPicker.create.loading': 'Analyzing link…',
  'productPicker.create.loadingShort': 'Analyzing',
  'productPicker.create.manualBefore': 'or ',
  'productPicker.create.manualEm': 'Create manually',
  'productPicker.create.invalidUrl': 'Enter a valid web URL',
  'productPicker.create.failed': 'Creation failed. Check the link and try again.',
  'productPicker.create.empty': 'Could not extract product details. Check the link and try again.',
  'productPicker.import.importing': 'Importing…',
  'productPicker.import.failed': 'Import failed',
  'productPicker.import.retry': 'Retry',
  'productPicker.import.delete': 'Delete',
});

function isEnglishLocale() {
  return typeof document !== 'undefined' && typeof document.documentElement?.lang === 'string' && document.documentElement.lang.toLowerCase().startsWith('en');
}

/**
 * 构造安全稳固的 i18n 解析器：
 * 只要传入的 customT 返回值为原始 key 或为空，一律强制回退到内置默认字典，杜绝暴露 raw key。
 * @param {((key: string, vars?: any) => string) | undefined} customT
 */
export function createSafeT(customT) {
  return (key, vars) => {
    if (typeof customT === 'function') {
      try {
        const res = customT(key, vars);
        if (typeof res === 'string' && res.trim() && res !== key) {
          return res;
        }
      } catch {
        // ignore error and fallback
      }
    }
    const dict = isEnglishLocale() ? DEFAULT_STRINGS_EN : DEFAULT_STRINGS;
    const template = dict[key] || DEFAULT_STRINGS[key] || key;
    if (!vars) return template;
    return template.replace(/\{(\w+)\}/g, (_, k) => (vars[k] == null ? '' : String(vars[k])));
  };
}

/**
 * 提取商品卡片的多图缩略列表（优先 media / thumbnails / images）
 * @param {any} product
 * @returns {string[]}
 */
// resolveThumbnails 由 @omnimux/client-shared/picker-cards/product-thumbnails 统一导出
