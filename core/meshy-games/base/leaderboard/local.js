// A player's own results on this device: each board's best and its last runs, for a game to show where no page
// answers (a preview, the game opened on its own, offline) and beside the world's board anywhere. They are kept in
// the browser's storage under the game's own key (../storage.js), and never sent: a run that began without a
// ticket cannot be checked, so it never reaches a world board. Where the browser keeps nothing they last the visit.
import { storageKey } from "../storage.js";
import { BETTER, BOARD_KEY, NAME, dimsKey } from "./values.js";
import { entryKeys, ranksBefore } from "./snapshot.js";

/** The runs kept of each board's sub-board, newest first. */
export const LOCAL_RUNS = 10;
/** The sub-boards kept of one game: past it the one played longest ago goes. */
const KEPT_SUBS = 64;
const NAME_IN_STORAGE = "leaderboard";

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const plain = (value) => JSON.parse(JSON.stringify(value));

/**
 * The boards of a game's own declaration (its meshy-game.json), as far as this file needs them where no page lists
 * them: each board's sort keys and dims by key. A board it cannot read is left out.
 * @param {unknown} declaration
 * @returns {Map<string, { sort: { name: string, better: string }[], dims: Record<string, string[]> }>}
 */
export function declaredBoards(declaration) {
  const boards = new Map();
  const list = isObject(declaration) ? /** @type {any} */ (declaration).leaderboards : null;
  for (const entry of Array.isArray(list) ? list : []) {
    if (!isObject(entry) || typeof entry.key !== "string" || !BOARD_KEY.test(entry.key)) {
      continue;
    }
    const sort = Array.isArray(entry.sort)
      ? entry.sort.map((key) => ({ name: key?.name, better: key?.better }))
      : // one sort key named after the metric: a time ranks lower first, a score or a count higher
        [{ name: entry.metric, better: entry.metric === "time" ? "lower" : "higher" }];
    const read =
      sort.length > 0 &&
      sort.every(
        (key) => typeof key.name === "string" && NAME.test(key.name) && BETTER.includes(key.better),
      );
    if (!read) {
      continue;
    }
    const dims = {};
    for (const [name, dim] of Object.entries(isObject(entry.dims) ? entry.dims : {})) {
      if (Array.isArray(dim?.values) && dim.values.length > 0) {
        dims[name] = dim.values.map(String);
      }
    }
    boards.set(entry.key, { sort, dims });
  }
  return boards;
}

/** One site's device records (site.js). `win` is the game's window. */
export class Local {
  /** @param {{ win: any }} options */
  constructor({ win }) {
    /** @type {any} */
    this.storage = null;
    try {
      this.storage = win?.localStorage ?? null;
    } catch {
      // a browser that refuses storage: the records last the visit
    }
    this.name = storageKey(NAME_IN_STORAGE);
    /** by `<board>|<dims key>`: `{ best, runs }`, each `{ run, value, keys?, at, onBoard }` @type {Record<string, { best: any, runs: any[] }>} */
    this.subs = {};
    try {
      const kept = JSON.parse(this.storage?.getItem(this.name) ?? "null");
      if (isObject(kept) && kept.v === 1 && isObject(kept.subs)) {
        for (const [id, sub] of Object.entries(kept.subs)) {
          if (isObject(sub) && Array.isArray(sub.runs)) {
            this.subs[id] = {
              best: isObject(sub.best) ? sub.best : null,
              runs: sub.runs.filter(isObject),
            };
          }
        }
      }
    } catch {
      // what was kept cannot be read: the records start again
    }
  }

  save() {
    try {
      this.storage?.setItem(this.name, JSON.stringify({ v: 1, subs: this.subs }));
    } catch {
      // full, or refused: the records last the visit
    }
  }

  /**
   * Keeps one run's entry on a board. `sort` is the board's, or null where nothing says how it ranks: the run is
   * then kept without a best.
   * @param {string} key @param {{ name: string, better: string }[] | null} sort @param {unknown} entry
   * @param {string} run the run's id @param {number} at when it ended, in ms since 1970
   */
  record(key, sort, entry, run, at) {
    const keys = entryKeys(sort ?? [], entry);
    if (!keys) {
      return;
    }
    const body = /** @type {any} */ (entry);
    const dims = isObject(body) && isObject(body.dims) ? body.dims : {};
    const id = `${key}|${dimsKey(Object.fromEntries(Object.entries(dims).map(([n, v]) => [n, String(v)])))}`;
    const names = Object.keys(keys);
    const line = {
      run,
      value: keys[sort?.[0]?.name ?? names[0]] ?? keys[names[0]],
      ...(names.length > 1 ? { keys } : {}),
      at,
      onBoard: false,
    };
    const sub = this.subs[id] ?? { best: null, runs: [] };
    delete this.subs[id];
    sub.runs = [line, ...sub.runs].slice(0, LOCAL_RUNS);
    const held = sub.best ? (sub.best.keys ?? entryKeys(sort ?? [], sub.best.value)) : null;
    if (sort && (!held || ranksBefore(sort, keys, held) > 0)) {
      sub.best = line;
    }
    this.subs[id] = sub;
    for (const oldest of Object.keys(this.subs)) {
      if (Object.keys(this.subs).length <= KEPT_SUBS) {
        break;
      }
      delete this.subs[oldest];
    }
    this.save();
  }

  /** Marks the run's entries on a board as taken by the world's board. @param {string} key @param {string} run */
  taken(key, run) {
    let changed = false;
    for (const [id, sub] of Object.entries(this.subs)) {
      if (!id.startsWith(`${key}|`)) {
        continue;
      }
      for (const line of [sub.best, ...sub.runs]) {
        if (line && line.run === run && !line.onBoard) {
          line.onBoard = true;
          changed = true;
        }
      }
    }
    if (changed) {
      this.save();
    }
  }

  /**
   * A board's records on this device: `{ best, runs }`, each `{ value, keys?, at, onBoard }`, runs newest first.
   * @param {string} key @param {Record<string, unknown>} [dims] the sub-board, for a board with dims
   */
  read(key, dims = {}) {
    const own = Object.fromEntries(
      Object.entries(isObject(dims) ? dims : {}).map(([n, v]) => [n, String(v)]),
    );
    const sub = this.subs[`${key}|${dimsKey(own)}`];
    const shown = ({ run: _run, ...line }) => line;
    return plain({ best: sub?.best ? shown(sub.best) : null, runs: (sub?.runs ?? []).map(shown) });
  }
}
