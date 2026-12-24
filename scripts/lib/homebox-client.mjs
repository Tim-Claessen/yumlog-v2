/**
 * Shared by the scripts that write to yumlog as Homebox's restricted account.
 * What it may do is set by the homebox_* policies: see AGENTS.md "Homebox's account".
 */

const SCHEMA = 'yumlog'; // same as src/lib/db-schema.ts
const {
  PUBLIC_SUPABASE_URL: url,
  PUBLIC_SUPABASE_ANON_KEY: anonKey,
  YUMLOG_BOT_EMAIL: email,
  YUMLOG_BOT_PASSWORD: password,
} = process.env;
// Same as INGREDIENT_SECTION_ORDER in src/lib/ingredient-sections.ts.
const AISLES = [
  'fresh produce', 'breakfast', 'tinned', 'spices', 'international food', 'other pantry',
  'baking', 'snacks', 'drinks', 'fridge', 'freezer',
];
let token = anonKey;

export async function api(path, { method = 'GET', body, prefer } = {}) {
  const res = await fetch(`${url}${path}`, {
    method,
    headers: {
      apikey: anonKey,
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
      'Accept-Profile': SCHEMA,
      'Content-Profile': SCHEMA,
      ...(prefer && { Prefer: prefer }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path.split('?')[0]}: ${res.status} ${text}`);
  return text ? JSON.parse(text) : null;
}

export async function signIn() {
  if (!url || !anonKey || !email || !password) {
    throw new Error("Missing env vars: run with --env-file pointing at the main checkout's .env");
  }
  const session = await api('/auth/v1/token?grant_type=password', {
    method: 'POST',
    body: { email, password },
  });
  token = session.access_token;
  if ((await api('/rest/v1/rpc/is_homebox', { method: 'POST', body: {} })) !== true) {
    throw new Error('Signed in, but yumlog.is_homebox() does not recognise this account');
  }
}

export async function readInput() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  return JSON.parse(input);
}

/** Compare { name, category } items with the registry. A new name needs a category. Writes nothing. */
export async function checkNewIngredients(items) {
  const registry = new Map(
    (await api('/rest/v1/ingredients?select=name,category')).map(row => [row.name, row.category]),
  );
  const newNames = new Map();
  for (const { name, category } of items) {
    if (registry.has(name)) continue;
    if (AISLES.includes(category)) newNames.set(name, category);
    else if (category || !newNames.has(name)) {
      throw new Error(`${name}: not in the registry, so it needs a "category": ${AISLES.join(', ')}`);
    }
  }
  return { registry, newNames };
}
