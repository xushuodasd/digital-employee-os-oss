type Topping = { id: string; name: string; priceCents: number };
type Drink = Topping & { kind: string; sugar: string[]; ice: string[]; toppings: Topping[] };
export type MilkTeaMenu = { name: string; drinks: Drink[] };
export type TeaFilters = { budget: string; kind: string; sugar: string; ice: string };
export type Selection = { drinkId: string; sugar: string; ice: string; toppings: string[] };
export type Recipe = Selection & { name: string; additions: string[]; totalCents: number };
export type MilkTeaState = {
  version: 1;
  menu: MilkTeaMenu | null;
  filters: TeaFilters;
  selection: Selection | null;
  recipes: Recipe[];
};

const MAX_MENU_BYTES = 80 * 1024;
export const MAX_RECIPES = 24;
export const emptyFilters: TeaFilters = { budget: '', kind: '', sugar: '', ice: '' };
const sugar = ['无糖', '三分糖', '半糖', '全糖'];
const ice = ['去冰', '少冰', '正常冰', '常温'];
const pearls = { id: 'pearl', name: '黑糖珍珠', priceCents: 200 };
const jelly = { id: 'jasmine', name: '茉莉冻', priceCents: 200 };
const cream = { id: 'cloud', name: '海盐奶盖', priceCents: 350 };

export const exampleMenu: MilkTeaMenu = {
  name: '本地示例菜单',
  drinks: [
    {
      id: 'classic',
      name: '乌龙鲜奶茶',
      kind: '奶茶',
      priceCents: 1500,
      sugar,
      ice,
      toppings: [pearls, jelly],
    },
    {
      id: 'iced-jasmine',
      name: '青提茉莉冰茶',
      kind: '果茶',
      priceCents: 1600,
      sugar: sugar.slice(0, 3),
      ice: ice.slice(0, 3),
      toppings: [jelly],
    },
    {
      id: 'oolong',
      name: '冷萃桂花乌龙',
      kind: '纯茶',
      priceCents: 1100,
      sugar: sugar.slice(0, 2),
      ice,
      toppings: [jelly],
    },
    {
      id: 'matcha',
      name: '海盐抹茶鲜乳',
      kind: '奶茶',
      priceCents: 2200,
      sugar,
      ice: ['少冰', '正常冰'],
      toppings: [cream, pearls],
    },
    {
      id: 'lemon',
      name: '手打香柠茶',
      kind: '果茶',
      priceCents: 1300,
      sugar: sugar.slice(1),
      ice: ['少冰', '正常冰'],
      toppings: [jelly],
    },
    { id: 'red-tea', name: '蜜香红茶', kind: '纯茶', priceCents: 900, sugar, ice, toppings: [] },
  ],
};

function object(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value: unknown, max: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim() === value &&
    value.length > 0 &&
    value.length <= max &&
    !/[\r\n\t]/.test(value)
  );
}

function price(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 99_999;
}

function textList(value: unknown, max: number, maxLength = 24): value is string[] {
  return (
    Array.isArray(value) &&
    value.length <= max &&
    value.every((item) => text(item, maxLength)) &&
    new Set(value).size === value.length
  );
}

function topping(value: unknown): value is Topping & Record<string, unknown> {
  return object(value) && text(value.id, 40) && text(value.name, 48) && price(value.priceCents);
}

function drink(value: unknown): value is Drink {
  return (
    object(value) &&
    topping(value) &&
    text(value.kind, 20) &&
    textList(value.sugar, 8) &&
    value.sugar.length > 0 &&
    textList(value.ice, 8) &&
    value.ice.length > 0 &&
    Array.isArray(value.toppings) &&
    value.toppings.length <= 8 &&
    value.toppings.every(topping) &&
    new Set(value.toppings.map((item) => item.id)).size === value.toppings.length
  );
}

function menu(value: unknown): value is MilkTeaMenu {
  return (
    object(value) &&
    text(value.name, 60) &&
    Array.isArray(value.drinks) &&
    value.drinks.length > 0 &&
    value.drinks.length <= 60 &&
    value.drinks.every(drink) &&
    new Set(value.drinks.map((item) => item.id)).size === value.drinks.length
  );
}

function menuFields({ name, drinks }: MilkTeaMenu): MilkTeaMenu {
  return {
    name,
    drinks: drinks.map(({ id, name, kind, priceCents, sugar, ice, toppings }) => ({
      id,
      name,
      kind,
      priceCents,
      sugar,
      ice,
      toppings: toppings.map(({ id, name, priceCents }) => ({ id, name, priceCents })),
    })),
  };
}

export function budgetCents(value: string) {
  if (!/^\d{1,4}(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, decimal = ''] = value.split('.');
  return Number(whole) * 100 + Number(decimal.padEnd(2, '0'));
}

function filters(value: unknown): value is TeaFilters {
  return (
    object(value) &&
    (value.kind === '' || text(value.kind, 20)) &&
    (value.sugar === '' || text(value.sugar, 24)) &&
    (value.ice === '' || text(value.ice, 24)) &&
    typeof value.budget === 'string' &&
    (value.budget === '' || budgetCents(value.budget) !== null)
  );
}

function selection(value: unknown): value is Selection & Record<string, unknown> {
  return (
    object(value) &&
    text(value.drinkId, 40) &&
    text(value.sugar, 24) &&
    text(value.ice, 24) &&
    textList(value.toppings, 8, 40)
  );
}

function recipe(value: unknown): value is Recipe {
  return (
    object(value) &&
    selection(value) &&
    text(value.name, 48) &&
    Array.isArray(value.additions) &&
    value.additions.length === value.toppings.length &&
    value.additions.every((name) => text(name, 48)) &&
    typeof value.totalCents === 'number' &&
    Number.isSafeInteger(value.totalCents) &&
    value.totalCents >= 0 &&
    value.totalCents <= 899_991
  );
}

export function decodeMilkTea(value: Record<string, unknown>): MilkTeaState {
  if (Object.keys(value).length === 0) {
    return { version: 1, menu: null, filters: emptyFilters, selection: null, recipes: [] };
  }
  if (
    value.version !== 1 ||
    !(value.menu === null || menu(value.menu)) ||
    !filters(value.filters) ||
    !(value.selection === null || selection(value.selection)) ||
    !Array.isArray(value.recipes) ||
    value.recipes.length > MAX_RECIPES ||
    !value.recipes.every(recipe)
  ) {
    throw new Error('无法读取已保存的菜单和配方。');
  }
  return {
    version: 1,
    menu: value.menu ? menuFields(value.menu) : null,
    filters: value.filters,
    selection: value.selection,
    recipes: value.recipes,
  };
}

export function matchingDrinks({ drinks }: MilkTeaMenu, options: TeaFilters) {
  const budget = budgetCents(options.budget.trim());
  if (options.budget.trim() && budget === null) return [];
  return drinks.filter(
    (item) =>
      (!options.kind || item.kind === options.kind) &&
      (!options.sugar || item.sugar.includes(options.sugar)) &&
      (!options.ice || item.ice.includes(options.ice)) &&
      (budget === null || budget >= item.priceCents),
  );
}

export function makeRecipe(drink: Drink, selection: Selection): Recipe | null {
  const additions = drink.toppings.filter((item) => selection.toppings.includes(item.id));
  if (
    selection.drinkId !== drink.id ||
    !drink.sugar.includes(selection.sugar) ||
    !drink.ice.includes(selection.ice) ||
    additions.length !== selection.toppings.length
  )
    return null;
  return {
    ...selection,
    toppings: additions.map((item) => item.id),
    name: drink.name,
    additions: additions.map((item) => item.name),
    totalCents: additions.reduce((total, item) => total + item.priceCents, drink.priceCents),
  };
}

export async function readMenuSource(raw: string, signal: AbortSignal): Promise<MilkTeaMenu> {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new Error('请输入完整的菜单 API 地址。');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error('请使用不含凭据、查询参数或片段的 HTTPS 地址。本地测试可使用 HTTP。');
  const response = await fetch(url.href, {
    credentials: 'omit',
    redirect: 'error',
    referrerPolicy: 'no-referrer',
    headers: { Accept: 'application/json' },
    signal,
  });
  if (!response.ok || !response.body) throw new Error('菜单 API 暂不可用。');
  const stream = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let source = '';
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await stream.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_MENU_BYTES) {
        await stream.cancel();
        throw new Error('菜单响应不能超过 80 KiB。');
      }
      source += decoder.decode(value, { stream: true });
    }
    source += decoder.decode();
  } finally {
    stream.releaseLock();
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(source);
  } catch {
    throw new Error('菜单 API 必须返回 JSON。');
  }
  if (!menu(parsed)) throw new Error('菜单数据格式不正确。请核对接口格式。');
  return menuFields(parsed);
}
