/**
 * Bulk-insert Nepali news publishers, for localhost testing.
 *
 * Every entry is `basis: 'public_feed'` and `licence.status: 'unknown'` — so
 * the collector may read their RSS to learn a story exists (that is just
 * reading the feed they chose to syndicate), but the publish gate still
 * refuses to put a summary on the reader app until a real agreement is
 * recorded (`licence.status === 'agreed'`). This lets you verify each feed's
 * format and see articles land in Incoming without pretending an agreement
 * exists.
 *
 * International wires (BBC, Reuters, TOI) are NOT in this list; those need
 * paid syndication agreements before any ingestion.
 *
 * Idempotent: a slug that already exists is left alone, not overwritten,
 * because you may have set a real licence on it.
 *
 * Run: npx tsx scripts/seed-publishers.ts
 */

import 'dotenv/config';
import { ObjectId } from 'mongodb';
import { applyValidators, connect, close, collections } from '@saar/db';

interface Seed {
  slug: string;
  displayName: string;
  homepageUrl: string;
  language: 'ne' | 'en';
  feedUrl: string | null;
  method: 'rss' | 'manual';
  priority?: number;
}

const PUBLISHERS: Seed[] = [
  // National news (Nepali)
  { slug: 'kantipur', displayName: 'Kantipur', homepageUrl: 'https://ekantipur.com', language: 'ne', method: 'rss', feedUrl: 'https://ekantipur.com/feed', priority: 10 },
  { slug: 'setopati', displayName: 'Setopati', homepageUrl: 'https://setopati.com', language: 'ne', method: 'rss', feedUrl: 'https://setopati.com/feed', priority: 15 },
  { slug: 'ratopati', displayName: 'Ratopati', homepageUrl: 'https://ratopati.com', language: 'ne', method: 'rss', feedUrl: 'https://ratopati.com/feed', priority: 20 },
  { slug: 'rightsanchar', displayName: 'Rightsanchar', homepageUrl: 'https://rightsanchar.com', language: 'ne', method: 'rss', feedUrl: 'https://rightsanchar.com/feed', priority: 40 },
  { slug: 'galaxy-khabar', displayName: 'Galaxy Khabar', homepageUrl: 'https://galaxykhabar.com', language: 'ne', method: 'manual', feedUrl: null, priority: 50 },
  { slug: 'nepal-munch', displayName: 'Nepal Munch', homepageUrl: 'https://nepalmunch.com', language: 'ne', method: 'manual', feedUrl: null, priority: 50 },

  // Economic / financial
  { slug: 'bizmandu', displayName: 'Bizmandu', homepageUrl: 'https://bizmandu.com', language: 'ne', method: 'rss', feedUrl: 'https://bizmandu.com/feed', priority: 30 },
  { slug: 'ktm-voice', displayName: 'KtmVoice', homepageUrl: 'https://ktmvoice.com', language: 'ne', method: 'manual', feedUrl: null, priority: 50 },
  { slug: 'sharesansar', displayName: 'ShareSansar', homepageUrl: 'https://sharesansar.com', language: 'en', method: 'rss', feedUrl: 'https://sharesansar.com/feed', priority: 30 },

  // Technology
  { slug: 'techpana', displayName: 'TechPana', homepageUrl: 'https://techpana.com', language: 'ne', method: 'rss', feedUrl: 'https://techpana.com/feed', priority: 40 },
  { slug: 'gadgetbyte', displayName: 'GadgetByte Nepal', homepageUrl: 'https://www.gadgetbytenepal.com', language: 'en', method: 'rss', feedUrl: 'https://www.gadgetbytenepal.com/feed', priority: 40 },

  // Health
  { slug: 'healthpati', displayName: 'HealthPati', homepageUrl: 'https://healthpati.com', language: 'ne', method: 'manual', feedUrl: null, priority: 50 },
  { slug: 'swasthya-khabar', displayName: 'Swasthya Khabarpatrika', homepageUrl: 'https://swasthyakhabar.com', language: 'ne', method: 'rss', feedUrl: 'https://swasthyakhabar.com/feed', priority: 50 },

  // Education
  { slug: 'edusanjal', displayName: 'Edusanjal', homepageUrl: 'https://edusanjal.com', language: 'en', method: 'rss', feedUrl: 'https://edusanjal.com/feed', priority: 50 },

  // Sports
  { slug: 'hamro-khelkud', displayName: 'Hamro Khelkud', homepageUrl: 'https://hamrokhelkud.com', language: 'ne', method: 'manual', feedUrl: null, priority: 50 },
  { slug: 'neplays', displayName: 'Neplays', homepageUrl: 'https://neplays.com', language: 'en', method: 'manual', feedUrl: null, priority: 50 },

  // English / culture / lifestyle
  { slug: 'nepali-times', displayName: 'Nepali Times', homepageUrl: 'https://nepalitimes.com', language: 'en', method: 'rss', feedUrl: 'https://nepalitimes.com/feed', priority: 20 },
  { slug: 'bbc-nepali', displayName: 'BBC News Nepali', homepageUrl: 'https://bbc.com/nepali', language: 'ne', method: 'manual', feedUrl: null, priority: 60 },
  { slug: 'mero-film', displayName: 'Mero Film', homepageUrl: 'https://merofilm.com', language: 'ne', method: 'manual', feedUrl: null, priority: 60 },
  { slug: 'nepal-auto', displayName: 'Nepal Auto', homepageUrl: 'https://nepalauto.com', language: 'en', method: 'manual', feedUrl: null, priority: 60 },
  { slug: 'about-nepal', displayName: 'About Nepal', homepageUrl: 'https://aboutnepal.com', language: 'en', method: 'manual', feedUrl: null, priority: 60 },
  { slug: 'yoho', displayName: 'Yoho', homepageUrl: 'https://yoho.com.np', language: 'en', method: 'manual', feedUrl: null, priority: 60 },
];

function toDoc(seed: Seed, now: Date) {
  return {
    _id: new ObjectId(),
    slug: seed.slug,
    displayName: seed.displayName,
    homepageUrl: seed.homepageUrl,
    logoUrl: null,
    language: seed.language,
    licence: {
      status: 'unknown' as const,
      agreementRef: null,
      agreedAt: null,
      contactEmail: null,
      images: false,
      fullText: false,
    },
    ingest: {
      method: seed.method,
      /* Key point: public_feed lets the collector read the RSS without a
         licence. Publishing is still gated by licence.status === 'agreed'. */
      basis: 'public_feed' as const,
      feedUrl: seed.feedUrl,
      api: null,
      apiUrl: null,
      youtubeChannelId: null,
      youtubeBoilerplate: null,
      pollIntervalMin: 15,
      lastPolledAt: null,
      lastSuccessAt: null,
      consecutiveFailures: 0,
    },
    priority: seed.priority ?? 50,
    isActive: seed.method === 'rss',
    createdAt: now,
    updatedAt: now,
  };
}

async function main(): Promise<void> {
  const uri = process.env.MONGO_URI;
  if (!uri) {
    console.error('MONGO_URI is not set in .env.');
    process.exit(1);
  }
  const db = await connect({ uri });
  /* Validators are a schema change: only the Mongo admin role may run collMod,
     and the prod app role is deliberately scoped not to. applyValidators is
     already run by the first server boot, so skip it here — all this script
     needs is inserts, which the app role does hold. */
  try {
    await applyValidators(db);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    if (/not authorized|collMod|Unauthorized/i.test(msg)) {
      console.log('(validators left alone: not authorized — fine on production, the server already set them up on boot)');
    } else {
      throw e;
    }
  }
  const c = collections(db);
  const now = new Date();

  const existing = new Set((await c.sources.find({}, { projection: { slug: 1 } }).toArray()).map((s) => s.slug));
  const toInsert = PUBLISHERS.filter((p) => !existing.has(p.slug));

  if (toInsert.length === 0) {
    console.log('All publishers already present — nothing to insert.');
  } else {
    await c.sources.insertMany(toInsert.map((p) => toDoc(p, now)) as never);
    console.log(`Inserted ${toInsert.length} publishers:`);
    for (const p of toInsert) console.log(`  + ${p.displayName.padEnd(28)} (${p.slug}) — ${p.method}${p.feedUrl ? ` ${p.feedUrl}` : ''}`);
  }

  const skipped = PUBLISHERS.filter((p) => existing.has(p.slug));
  if (skipped.length > 0) {
    console.log(`\nLeft alone (already in sources): ${skipped.map((p) => p.slug).join(', ')}`);
  }

  console.log('\nNotes:');
  console.log('  - basis: public_feed → the collector may poll the feed without a licence.');
  console.log('  - licence.status: unknown → publishing a summary is still refused until set to "agreed".');
  console.log('  - Manual publishers have isActive=false; use them to copy stories by hand only.');
  console.log('  - If a feed URL returns 404 or is wrong, open the publisher in the CMS and fix it.');

  await close();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
