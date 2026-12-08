// Dollar cost of one API response. Idea and token split from claude-storehouse (MIT, Sumonta Saha Mridul,
// src/scan/prices.js); the prices are re-checked against Anthropic's list (cached 2026-11-03), not copied.

/** Prices above LONG_PROMPT tokens of prompt (input + cache reads + cache writes), for models priced that way. */
const LONG_PROMPT = 100_000;
type Rates = [input: number, output: number, cacheRead: number];

/**
 * [model id, input, output, cache read, long-prompt rates] in $ per million tokens. A dated or suffixed id matches
 * its base id.
 */
const PRICES: [string, ...Rates, Rates?][] = [
  ["claude-fable-5-2", 8, 40, 0.2],
  ["claude-mythos-5-2", 8, 40, 0.2],
  ["claude-fable-5-1", 10, 50, 0.25],
  ["claude-mythos-5-1", 10, 50, 0.25],
  ["claude-fable-5", 10, 50, 1],
  ["claude-mythos-5", 10, 50, 1],
  ["claude-opus-5-5", 4, 20, 0.2],
  ["claude-opus-5", 5, 25, 0.5],
  ["claude-opus-4-8", 5, 25, 0.5],
  ["claude-opus-4-7", 5, 25, 0.5],
  ["claude-opus-4-6", 5, 25, 0.5],
  ["claude-opus-4-5", 5, 25, 0.5],
  ["claude-opus-4-1", 15, 75, 1.5],
  ["claude-opus-4", 15, 75, 1.5],
  ["claude-sonnet-5-5", 2, 10, 0.1],
  ["claude-sonnet-5", 2, 10, 0.2],
  ["claude-sonnet-4-6", 3, 15, 0.3],
  ["claude-sonnet-4-5", 3, 15, 0.3],
  ["claude-sonnet-4", 3, 15, 0.3],
  // cache reads are not on the price list for Haiku 5.5: 0.1x input, the usual ratio
  ["claude-haiku-5-5", 0.1, 0.5, 0.01, [0.5, 2.5, 0.05]],
  ["claude-haiku-4-5", 1, 5, 0.1],
];
// longest first, so claude-fable-5-2 never falls through to claude-fable-5
PRICES.sort((a, b) => b[0].length - a[0].length);

/** The usage object of a Claude response, as transcripts record it. */
export interface RawUsage {
  input_tokens?: number;
  output_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  cache_creation?: { ephemeral_1h_input_tokens?: number };
  speed?: string;
}

/** $ for one response, or undefined for a model with no known price (e.g. "<synthetic>"). */
export function costUsd(model: unknown, u: RawUsage): number | undefined {
  if (typeof model !== "string") return undefined;
  const row = PRICES.find(([id]) => model === id || model.startsWith(`${id}-`));
  if (!row) return undefined;
  const write = u.cache_creation_input_tokens ?? 0;
  const prompt = (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + write;
  const [input, output, cacheRead] = row[4] && prompt > LONG_PROMPT ? row[4] : [row[1], row[2], row[3]];
  const write1h = Math.min(u.cache_creation?.ephemeral_1h_input_tokens ?? 0, write);
  const dollars =
    (u.input_tokens ?? 0) * input +
    (u.output_tokens ?? 0) * output +
    (u.cache_read_input_tokens ?? 0) * cacheRead +
    (write - write1h) * input * 1.25 + // 5-minute cache writes
    write1h * input * 2;
  return ((u.speed === "fast" ? 2 : 1) * dollars) / 1e6; // fast mode is 2x on every model that has it
}
