/**
 * Sections and settings for an empty database, and nothing else.
 *
 * `npm run db:seed` also creates the sections, but it fills the database with
 * fictional stories and sources first and empties staff, sources and articles.
 * This creates only what the app cannot run without: the sections (categories)
 * and the settings document. It adds whatever is missing and changes nothing
 * that is already there, so it is safe to run again.
 *
 * Run: npx tsx scripts/setup-sections.ts
 */

import 'dotenv/config';
import { ObjectId } from 'mongodb';
import { applyValidators, connect, close, collections } from '@saar/db';
import { MVP_CATEGORIES, DEFAULT_CONFIG } from '@saar/schemas';

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set in .env.');
    process.exit(1);
  }
  const db = await connect({ uri });
  await applyValidators(db);
  const c = collections(db);

  if (!(await c.config.findOne({ _key: 'singleton' } as never))) {
    await c.config.insertOne({ _id: new ObjectId(), _key: 'singleton', ...DEFAULT_CONFIG } as never);
    console.log('  settings created');
  } else {
    console.log('  settings already there');
  }

  let added = 0;
  for (const cat of MVP_CATEGORIES) {
    if (await c.categories.findOne({ slug: cat.slug } as never)) continue;
    await c.categories.insertOne({ _id: new ObjectId(), ...cat } as never);
    added += 1;
  }
  console.log(`  ${added} sections added, ${MVP_CATEGORIES.length - added} already there`);

  await close();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
