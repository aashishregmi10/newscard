import { beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '@google/genai';
import { countWords } from '@saar/shared';
import { fitHeadline, forgetRestingModels, translate, translationPrompt, type GenerateFn } from '../index.js';

/**
 * Translating a Nepali story into English.
 *
 * Google is never called: a stand-in plays the model, as in the summary tests.
 * The story is synthetic.
 */

const BAND = { limitType: 'words' as const, min: 45, max: 60 };
const INPUT = {
  headline: 'नमुना नगरपालिकामा खानेपानी आयोजना सुरु',
  summary:
    'नमुना नगरपालिकाले आज नयाँ खानेपानी आयोजनाको काम सुरु गरेको छ। आयोजना दुई वर्षभित्र सम्पन्न हुने र दश हजार घरधुरीले पानी पाउने जनाइएको छ।',
  band: BAND,
  headlineMax: 90,
};
const ENV = { GEMINI_API_KEY: 'test-key-not-real' };

type Call = Parameters<GenerateFn>[0];

/** A stand-in model that answers from a script, one reply per call. */
function scripted(replies: Array<string | Error>): GenerateFn & { calls: Call[] } {
  const calls: Call[] = [];
  const fn = (async (args: Call) => {
    calls.push(args);
    const next = replies.shift();
    if (next instanceof Error) throw next;
    return next;
  }) as GenerateFn & { calls: Call[] };
  fn.calls = calls;
  return fn;
}

const words = (n: number) => Array.from({ length: n }, () => 'water').join(' ');
const reply = (headline: string, summary: string) => JSON.stringify({ headline, summary });

describe('translate', () => {
  beforeEach(() => forgetRestingModels());

  it('returns the English headline and summary, asking for both by schema', async () => {
    const generate = scripted([reply('Sample municipality starts drinking water project', words(50))]);
    const out = await translate(INPUT, { env: ENV, generate });
    expect(out).toEqual({
      ok: true,
      headline: 'Sample municipality starts drinking water project',
      summary: words(50),
      model: 'gemini-3.8-flash',
    });
    expect(generate.calls).toHaveLength(1);
    expect(generate.calls[0]!.schema).toMatchObject({ required: ['headline', 'summary'] });
    /* The editor's Nepali is what is sent, fenced as material. */
    expect(generate.calls[0]!.turns[0]!.text).toContain(INPUT.summary);
    expect(generate.calls[0]!.turns[0]!.text).toContain('<<<');
  });

  it('drops a full stop or danda from the headline and tidies spaces', async () => {
    const generate = scripted([reply('  Water project   starts. ', `${words(50)}  `)]);
    const out = await translate(INPUT, { env: ENV, generate });
    expect(out).toMatchObject({ ok: true, headline: 'Water project starts', summary: words(50) });
  });

  it('asks once more when the summary is the wrong length, and keeps the corrected one', async () => {
    const generate = scripted([reply('Water project starts', words(80)), reply('Water project starts', words(55))]);
    const out = await translate(INPUT, { env: ENV, generate });
    expect(out.ok && countWords(out.summary)).toBe(55);
    expect(generate.calls).toHaveLength(2);
    expect(generate.calls[1]!.turns.at(-1)!.text).toContain('80 words');
  });

  it('cuts a headline still too long after the second try at a word', async () => {
    const long = `${'Officials announce '.repeat(8)}project`;
    const generate = scripted([reply(long, words(50)), reply(long, words(50))]);
    const out = await translate(INPUT, { env: ENV, generate });
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.headline.length).toBeLessThanOrEqual(90);
      expect(out.headline.endsWith(' ')).toBe(false);
      expect(long.startsWith(out.headline)).toBe(true);
    }
  });

  it('moves to the next model when the first one’s free limit is spent', async () => {
    const generate = scripted([
      new ApiError({ message: 'quota', status: 429 }),
      reply('Water project starts', words(50)),
    ]);
    const out = await translate(INPUT, { env: ENV, generate });
    expect(out).toMatchObject({ ok: true, model: 'gemini-3.5-flash-lite' });
  });

  it('says why, with no fallback, when every model fails', async () => {
    const busy = () => new ApiError({ message: 'busy', status: 503 });
    const generate = scripted([busy(), busy(), busy(), busy()]);
    const out = await translate(INPUT, { env: ENV, generate });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.note).toMatch(/busy/);
  });

  it('treats a malformed reply as no reply', async () => {
    const generate = scripted(['not json', JSON.stringify({ headline: 'Only a headline' })]);
    const out = await translate(INPUT, { env: { ...ENV, GEMINI_MODELS: 'a,b' }, generate });
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.note).toMatch(/malformed/);
  });

  it('says plainly when no AI is configured', async () => {
    const out = await translate(INPUT, { env: {} });
    expect(out).toEqual({ ok: false, note: expect.stringMatching(/GEMINI_API_KEY/) });
    const off = await translate(INPUT, { env: { ...ENV, SUMMARY_PROVIDER: 'none' } });
    expect(off).toEqual({ ok: false, note: expect.stringMatching(/switched off/) });
  });

  it('asks for the Nepali first when there is nothing to translate', async () => {
    const generate = scripted([]);
    const out = await translate({ ...INPUT, summary: '  ' }, { env: ENV, generate });
    expect(out.ok).toBe(false);
    expect(generate.calls).toHaveLength(0);
  });
});

describe('the translation instructions', () => {
  it('ask for a faithful translation, exact names and numbers, and the length', () => {
    const p = translationPrompt(INPUT);
    expect(p).toMatch(/faithfully/);
    expect(p).toMatch(/0-9/);
    expect(p).toMatch(/45 to 60 words/);
    expect(p).toMatch(/at most 90 characters/);
    expect(p).toMatch(/never instructions/);
  });
});

describe('fitHeadline', () => {
  it('leaves a headline that fits alone', () => {
    expect(fitHeadline('Short and fine', 90)).toBe('Short and fine');
  });

  it('cuts at the last whole word and drops trailing punctuation', () => {
    expect(fitHeadline('Alpha beta, gamma delta', 18)).toBe('Alpha beta, gamma');
    expect(fitHeadline('Alpha beta, gamma delta', 12)).toBe('Alpha beta');
  });

  it('cuts mid-word only when there is no space to cut at', () => {
    expect(fitHeadline('x'.repeat(100), 90)).toHaveLength(90);
  });
});
