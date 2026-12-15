export type Meal = {
  name: string;
  campus: string;
  slot: string;
  flavor: string;
  cents: number;
};
export type Filters = { campus: string; slot: string; flavor: string; budget: string };
export type Choice = { id: string; meal: Meal; at: string };
export type FoodState = {
  version: 1;
  menu: Meal[] | null;
  filters: Filters;
  favorites: Meal[];
  history: Choice[];
};

const MAX_ROWS = 150;
export const MAX_IMPORT_BYTES = 64 * 1024;
export const MAX_FAVORITES = 30;
export const MAX_CHOICES = 20;
const MAX_CENTS = 999_999;
export const emptyFilters: Filters = { campus: '', slot: '', flavor: '', budget: '' };

function object(raw: unknown): raw is Record<string, unknown> {
  return !!raw && typeof raw === 'object' && !Array.isArray(raw);
}

function validText(raw: unknown, max: number): raw is string {
  return (
    typeof raw === 'string' &&
    raw.trim() === raw &&
    raw.length > 0 &&
    raw.length <= max &&
    !/[\r\n\t]/.test(raw)
  );
}

export function parsePrice(raw: string) {
  if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(raw)) return null;
  const [whole, fraction = ''] = raw.split('.');
  return Number(whole) * 100 + Number(fraction.padEnd(2, '0'));
}

function isMeal(raw: unknown): raw is Meal {
  return (
    object(raw) &&
    validText(raw.name, 60) &&
    validText(raw.campus, 32) &&
    validText(raw.slot, 16) &&
    validText(raw.flavor, 20) &&
    typeof raw.cents === 'number' &&
    Number.isSafeInteger(raw.cents) &&
    raw.cents >= 0 &&
    raw.cents <= MAX_CENTS
  );
}

export function mealKey(meal: Meal) {
  return JSON.stringify([meal.name, meal.campus, meal.slot, meal.flavor, meal.cents]);
}

export function readMenu(text: string): Meal[] {
  if (new TextEncoder().encode(text).byteLength > MAX_IMPORT_BYTES) {
    throw new Error('菜单不能超过 64 KiB。');
  }
  const menu: Meal[] = [];
  const seen = new Set<string>();
  for (const [index, row] of text.split(/\r?\n/).entries()) {
    if (!row.trim()) continue;
    const columns = row.split(row.includes('\t') ? '\t' : '|').map((cell) => cell.trim());
    const [name, campus, slot, amount, flavor] = columns;
    if (menu.length === 0 && columns.join('|') === '餐点|园区|餐别|价格|口味') {
      continue;
    }
    const cents = parsePrice(amount ?? '');
    const meal = { name, campus, slot, flavor, cents };
    if (columns.length !== 5 || !isMeal(meal)) {
      throw new Error(`第 ${index + 1} 行有误。请填写餐点、园区、餐别、价格和口味。`);
    }
    const key = mealKey(meal);
    if (seen.has(key)) throw new Error(`第 ${index + 1} 行和前面的餐点重复。`);
    seen.add(key);
    menu.push(meal);
    if (menu.length > MAX_ROWS) throw new Error('一份菜单最多包含 150 道餐点。');
  }
  if (!menu.length) throw new Error('请至少填写一行餐点。');
  return menu;
}

export const exampleMenu = readMenu(`
桂花小米粥|良乡校区|早餐|4|清淡
牛肉锅贴|良乡校区|早餐|9|鲜香
菌菇豆腐饭|良乡校区|午餐|14|素食
番茄牛腩饭|良乡校区|午餐|18|鲜香
香拌鸡丝荞麦面|良乡校区|午餐|16.5|微辣
鸡蛋灌饼|良乡校区|晚餐|10|鲜香
砂锅小馄饨|良乡校区|晚餐|13|清淡
鸡蛋青菜面|中关村校区|早餐|9|清淡
紫米燕麦奶|中关村校区|早餐|7|素食
香辣鱼片套餐|中关村校区|午餐|22|微辣
萝卜牛腩粉|中关村校区|午餐|17|鲜香
豆花杂粮饭|中关村校区|晚餐|15|素食
葱油拌面|中关村校区|晚餐|11|清淡
`);

function isFilters(raw: unknown): raw is Filters {
  return (
    object(raw) &&
    (raw.campus === '' || validText(raw.campus, 32)) &&
    (raw.slot === '' || validText(raw.slot, 16)) &&
    (raw.flavor === '' || validText(raw.flavor, 20)) &&
    typeof raw.budget === 'string' &&
    (raw.budget === '' || parsePrice(raw.budget) !== null)
  );
}

function isChoice(raw: unknown): raw is Choice {
  return (
    object(raw) &&
    validText(raw.id, 100) &&
    isMeal(raw.meal) &&
    typeof raw.at === 'string' &&
    Number.isFinite(Date.parse(raw.at))
  );
}

export function decodeFoodState(raw: Record<string, unknown>): FoodState {
  if (Object.keys(raw).length === 0) {
    return { version: 1, menu: null, filters: emptyFilters, favorites: [], history: [] };
  }
  const { menu, filters, favorites, history } = raw;
  if (
    raw.version !== 1 ||
    !(
      menu === null ||
      (Array.isArray(menu) && menu.length > 0 && menu.length <= MAX_ROWS && menu.every(isMeal))
    ) ||
    !isFilters(filters) ||
    !Array.isArray(favorites) ||
    favorites.length > MAX_FAVORITES ||
    !favorites.every(isMeal) ||
    !Array.isArray(history) ||
    history.length > MAX_CHOICES ||
    !history.every(isChoice)
  ) {
    throw new Error('无法读取已保存的用餐记录。');
  }
  return { version: 1, menu, filters, favorites, history };
}

export function matchingMeals(menu: Meal[], filters: Filters) {
  const budget = parsePrice(filters.budget.trim());
  if (filters.budget.trim() && budget === null) return [];
  return menu.filter(
    (meal) =>
      (!filters.campus || meal.campus === filters.campus) &&
      (!filters.slot || meal.slot === filters.slot) &&
      (!filters.flavor || meal.flavor === filters.flavor) &&
      (budget === null || meal.cents <= budget),
  );
}
