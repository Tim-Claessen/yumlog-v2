/**
 * Add items to the shared shopping list, signed in as Homebox's restricted account.
 *
 *   node --env-file=$HOME/.repos/yumlog-v2/.env scripts/add-to-shopping-list.mjs [--dry-run] <<'JSON'
 *   [{ "name": "potato" }, { "name": "haloumi", "quantity": 2, "category": "fridge" }]
 *   JSON
 *
 * Names are canonical registry names: lowercase and singular (see AGENTS.md).
 * A name not in the registry yet needs a "category" (an aisle). "unit" is "each" (default) or "g".
 * Merges like the app: same ingredient + unit adds the quantities. Ticked-off matches are
 * unticked and take the new quantity.
 */

import { api, checkNewIngredients, readInput, signIn } from './lib/homebox-client.mjs';

const dryRun = process.argv.includes('--dry-run');
const items = await readInput();
for (const item of items) {
  if (!item.name || item.name !== item.name.trim().toLowerCase()) {
    throw new Error(`Name must be lowercase and trimmed: ${JSON.stringify(item.name)}`);
  }
  item.unit ??= 'each';
  item.quantity ??= null;
  if (!['each', 'g'].includes(item.unit)) throw new Error(`${item.name}: unit must be "each" or "g"`);
  if (item.quantity !== null && !(typeof item.quantity === 'number' && item.quantity > 0)) {
    throw new Error(`${item.name}: quantity must be a number above 0`);
  }
}

await signIn();

// Check every name before writing anything.
const { registry, newNames } = await checkNewIngredients(items);
for (const { name } of items) {
  if (registry.get(name) === null) throw new Error(`${name}: marked "not shopped" in the registry`);
}

const list = await api('/rest/v1/shopping_list?select=id,ingredient,quantity,unit,checked,position');
console.log(`New ingredients: ${[...newNames.keys()].join(', ') || 'none'}`);
if (newNames.size && !dryRun) {
  await api('/rest/v1/ingredients', {
    method: 'POST',
    body: [...newNames].map(([name, category]) => ({ name, category })),
  });
}

let position = Math.max(0, ...list.map(row => row.position ?? 0));
for (const { name, quantity, unit } of items) {
  const match = list.find(row => row.ingredient === name && (row.unit ?? '') === unit);
  if (match) {
    const total = match.checked || (match.quantity === null && quantity === null)
      ? quantity
      : (match.quantity ?? 0) + (quantity ?? 0);
    console.log(`${match.checked ? 'untick' : 'merge'}: ${name}`);
    if (!dryRun) {
      await api(`/rest/v1/shopping_list?id=eq.${match.id}`, {
        method: 'PATCH',
        body: { quantity: total, checked: false },
      });
    }
    Object.assign(match, { quantity: total, checked: false });
  } else {
    const row = { ingredient: name, quantity, unit, checked: false, position: ++position };
    console.log(`add: ${name}`);
    if (dryRun) {
      list.push(row);
    } else {
      list.push(...(await api('/rest/v1/shopping_list', {
        method: 'POST',
        body: row,
        prefer: 'return=representation',
      })));
    }
  }
}

if (dryRun) {
  console.log('Dry run: nothing written.');
} else {
  console.log('\nShopping list now:');
  const after = await api('/rest/v1/shopping_list?select=ingredient,quantity,unit,checked&order=position');
  for (const row of after) {
    console.log(`${row.checked ? '[x]' : '[ ]'} ${row.ingredient}${row.quantity === null ? '' : ` (${row.quantity} ${row.unit})`}`);
  }
}
