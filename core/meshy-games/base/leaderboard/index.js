// Leaderboards, one of every game's capabilities (README.md): the boards the page around the game lists, a run
// started and handed in, a board's rows read for the game to draw, a room's results. Imported from this file, as
// each capability in base/ is from its own; it holds nothing else and needs nothing else of the SDK. A game with
// rules, for several players, takes kit.js beside it; a game for one player never loads that file.
//
//   import { meshySite } from "./core/meshy-games/base/leaderboard/index.js";
//   const site = meshySite();                         asks the page what it offers, once per window
//   const board = site.leaderboard("high-score");     a key the game's declaration lists
//   const run = board.start();                        a run at once; its prefetch on run.ready
//   board.place(score);                               where it would stand, from what is known: nothing is read
//   const result = await run.end({ "high-score": 412 });
//   board.local();                                    the player's own results on this device
//
// Outside a page that answers (the game opened on its own, a preview, a page that does not speak this) nothing more
// is posted and every board is unavailable: the game plays on.
import { SDK_VERSION, createSite } from "./site.js";

export { QUERY_TIMEOUT_MS } from "./board.js";
export {
  BOARD,
  BOARD_OPS,
  CAPS,
  CAPS_OPS,
  ID_MAX,
  MIN_GAP_MS,
  PAGE_GAP_MS,
  PROTOCOL,
  targetOf,
} from "./channel.js";
export { FEATURES, LEADERBOARD_V } from "./context.js";
export { LOCAL_RUNS } from "./local.js";
export { CHECKPOINT_GAP_MS, CONTEXT_WAIT_MS, READY_MS, SCORE_TIMEOUT_MS } from "./run.js";
export { SDK_ID, SDK_NAME, SDK_VERSION, createSite } from "./site.js";
export { READS_PER_MINUTE, SNAPSHOT_MS } from "./snapshot.js";
export { REASONS, RESULTS_MAX } from "./values.js";

const SITE = Symbol.for("meshy-games:leaderboard");

/**
 * The page this game runs in, once per window: a second call returns the same site. A newer copy of these files in
 * the same window (a game rebuilt while it runs) takes over from an older one.
 * @param {Parameters<typeof createSite>[0]} [options]
 */
export function meshySite(options = {}) {
  const shared = /** @type {any} */ (globalThis);
  const older = shared[SITE];
  if (older?.version === SDK_VERSION && older.api) {
    return older.api;
  }
  older?.retire?.();
  const site = createSite(options);
  shared[SITE] = site;
  return site.api;
}
