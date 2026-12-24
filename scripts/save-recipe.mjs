/**
 * Create or edit a recipe as Homebox's restricted account (it can't delete recipes).
 *
 *   node --env-file=$HOME/.repos/yumlog-v2/.env scripts/save-recipe.mjs [--edit <slug>] [--dry-run] < recipe.json
 *   node --env-file=$HOME/.repos/yumlog-v2/.env scripts/save-recipe.mjs --show <slug>
 *
 * --show prints an existing recipe in the input format: change that and pass it to --edit.
 * An edit replaces the whole recipe, so it first saves the old version to
 * ~/.local/share/yumlog-recipe-backups/ (restore: pass that file to --edit).
 *
 * { "title", "category", "protein", "cook_time_min", "source_url",
 *   "method": ["Label: step"], "tips": [], "substitutions": [],
 *   "ingredients": [{ "name", "category", "display_name", "quantity", "unit" }] }
 *
 * Ingredient names are canonical registry names (lowercase, singular); one not in the registry
 * yet needs a "category" (an aisle). See AGENTS.md for the text formats.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { api, checkNewIngredients, readInput, signIn } from './lib/homebox-client.mjs';

// Same as UNIT_OPTIONS in src/lib/recipe-editor.ts (Node can't import the .ts file).
const UNITS = [
  'g', 'kg', 'mg', 'ml', 'l', 'cup', 'tsp', 'tbsp', 'oz', 'lb',
  'each', 'pinch', 'dash', 'handful', 'sprig', 'part',
];

const { values: args } = parseArgs({
  options: { edit: { type: 'string' }, show: { type: 'string' }, 'dry-run': { type: 'boolean' } },
});

const splitLines = text => (text ?? '').split('\n').map(l => l.trim()).filter(Boolean);
const joinLines = lines => (lines ?? []).map(l => l.trim()).filter(Boolean).join('\n') || null;

async function load(slug) {
  const eq = encodeURIComponent(slug);
  const [recipe] = await api(`/rest/v1/recipes?slug=eq.${eq}`);
  if (!recipe) return null;
  const lines = await api(`/rest/v1/recipe_ingredients?recipe_slug=eq.${eq}&order=id`);
  return {
    lineIds: lines.map(l => l.id),
    data: {
      title: recipe.title,
      category: recipe.category,
      protein: recipe.protein,
      cook_time_min: recipe.cook_time_min,
      source_url: recipe.source_url,
      method: splitLines(recipe.method),
      tips: splitLines(recipe.tips),
      substitutions: splitLines(recipe.substitutions),
      ingredients: lines.map(l => ({
        name: l.ingredient,
        display_name: l.display_name,
        quantity: l.quantity,
        unit: l.unit,
      })),
    },
  };
}

if (args.show) {
  await signIn();
  const found = await load(args.show);
  if (!found) throw new Error(`No recipe "${args.show}"`);
  console.log(JSON.stringify(found.data, null, 2));
  process.exit();
}

const input = await readInput();
const method = joinLines(input.method);
if (!input.title?.trim() || !input.category || !method || !input.ingredients?.length) {
  throw new Error('title, category, method and ingredients are required');
}
if (!Number.isInteger(input.cook_time_min)) throw new Error('cook_time_min must be a whole number');
for (const { name, quantity, unit } of input.ingredients) {
  if (!name || name !== name.trim().toLowerCase()) {
    throw new Error(`Name must be lowercase and trimmed: ${JSON.stringify(name)}`);
  }
  if (unit != null && !UNITS.includes(unit)) throw new Error(`${name}: unknown unit "${unit}"`);
  if (quantity != null && !(typeof quantity === 'number' && quantity > 0)) {
    throw new Error(`${name}: quantity must be a number above 0`);
  }
}

// Same slug rule as src/lib/slug.ts. A slug never changes on edit.
const slug = args.edit ?? input.title.toLowerCase()
  .replace(/['']/g, '')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

await signIn();
const existing = await load(slug);
if (args.edit && !existing) throw new Error(`No recipe "${slug}"`);
if (!args.edit && existing) throw new Error(`"${slug}" already exists: use --edit ${slug}`);

const { newNames } = await checkNewIngredients(input.ingredients);
console.log(`${args.edit ? 'Edit' : 'Create'}: ${slug}`);
console.log(`New ingredients: ${[...newNames.keys()].join(', ') || 'none'}`);
if (args['dry-run']) {
  console.log('Dry run: nothing written.');
  process.exit();
}

if (existing) {
  const dir = join(homedir(), '.local/share/yumlog-recipe-backups');
  mkdirSync(dir, { recursive: true });
  const file = join(dir, `${slug}.${new Date().toISOString().replaceAll(':', '-')}.json`);
  writeFileSync(file, JSON.stringify(existing.data, null, 2));
  console.log(`Old version saved to ${file}`);
}

if (newNames.size) {
  await api('/rest/v1/ingredients', {
    method: 'POST',
    body: [...newNames].map(([name, category]) => ({ name, category })),
  });
}

// Recipe row first, as the app does: this write triggers the site rebuild.
const row = {
  title: input.title.trim(),
  category: input.category,
  protein: input.protein || null,
  cook_time_min: input.cook_time_min,
  source_url: input.source_url || null,
  method,
  tips: joinLines(input.tips),
  substitutions: joinLines(input.substitutions),
};
if (existing) {
  await api(`/rest/v1/recipes?slug=eq.${encodeURIComponent(slug)}`, { method: 'PATCH', body: row });
} else {
  await api('/rest/v1/recipes', { method: 'POST', body: { slug, ...row } });
}

// New lines go in before the old ones come out, so a failure can't leave none.
await api('/rest/v1/recipe_ingredients', {
  method: 'POST',
  body: input.ingredients.map(({ name, display_name, quantity, unit }) => ({
    recipe_slug: slug,
    ingredient: name,
    display_name: display_name || name,
    quantity: quantity ?? null,
    unit: unit ?? null,
  })),
});
if (existing?.lineIds.length) {
  await api(`/rest/v1/recipe_ingredients?id=in.(${existing.lineIds.join(',')})`, { method: 'DELETE' });
}

console.log(`Saved. In about 3 minutes: https://yumlog.timclaessen.com/recipes/${slug}`);
