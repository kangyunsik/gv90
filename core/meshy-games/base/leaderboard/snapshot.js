// What is remembered of each board, so that a game reads little. A list's answer (one board's view, period and
// sub-board) is kept SNAPSHOT_MS and given again in that time, and a load sends at most READS_PER_MINUTE reads a
// minute, all boards together: a game that asks every frame gets what is kept, and nothing is posted. When a run's
// answer comes, the player's own row is put into what is kept, so nothing is read again; and where a value would
// stand among the rows known is worked out here, for a game to show while it is played. Nothing here posts or stores.
import { dimsKey } from "./values.js";

/** How long a list's answer is given again without asking the page. */
export const SNAPSHOT_MS = 60_000;
/** The reads (lists and queries) one load sends in any minute, all boards together. */
export const READS_PER_MINUTE = 6;
const MINUTE_MS = 60_000;
/** The lists kept: past it the oldest goes. */
const KEPT = 64;

const plain = (value) => JSON.parse(JSON.stringify(value));
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/** One list's name: a board's view, period and sub-board. */
export const listId = (key, view, period, dims) => `${key}|${view}|${period}|${dimsKey(dims)}`;

/**
 * An entry's sort keys by name, whole numbers: a number or `{ value }` for a board of one sort key, or `{ keys }`;
 * null when it is none of these.
 * @param {{ name: string }[]} sort @param {unknown} entry
 * @returns {Record<string, number> | null}
 */
export function entryKeys(sort, entry) {
  const body = /** @type {any} */ (typeof entry === "number" ? { value: entry } : entry);
  if (!isObject(body)) {
    return null;
  }
  const keys = isObject(body.keys) ? body.keys : { [sort[0]?.name ?? "value"]: body.value };
  const out = {};
  for (const [name, value] of Object.entries(keys)) {
    if (typeof value !== "number" || !Number.isFinite(value)) {
      return null;
    }
    out[name] = Math.round(value);
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Whether `a` ranks before `b` on a board sorted by `sort`: 1 when it does, -1 when it ranks after, 0 when they are
 * the same or a key is not known.
 * @param {{ name: string, better: string }[]} sort @param {Record<string, number>} a @param {Record<string, number>} b
 */
export function ranksBefore(sort, a, b) {
  for (const { name, better } of sort) {
    const [x, y] = [a[name], b[name]];
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      return 0;
    }
    if (x !== y) {
      return (better === "lower" ? x < y : x > y) ? 1 : -1;
    }
  }
  return 0;
}

/** A row's sort keys: its `keys`, or its value under the board's first key. */
const rowKeys = (sort, row) => row.keys ?? { [sort[0].name]: row.value };

/**
 * A world list with the player's own row where a run's answer puts it, or null when it cannot be told from what is
 * known (the list is then read again when next asked for).
 * @param {any} answer the list kept @param {number} limit the rows it was asked for
 * @param {{ rank: number | null, best: number | null }} line the player's place in this list's period
 * @param {any} outcome the board's outcome (run.js)
 */
function withOwn(answer, limit, line, outcome) {
  const before = answer.rows.find((row) => row.me) ?? null;
  const mine =
    outcome.neighbours?.find((row) => row.me) ?? before ?? answer.around.find((row) => row.me);
  const me = {
    achievedAt: null,
    ...answer.me,
    rank: line.rank,
    best: line.best,
    hidden: false,
    ...(outcome.keys ? { keys: { ...outcome.keys } } : {}),
  };
  delete me.rankOver;
  const rows = answer.rows.filter((row) => !row.me).map((row) => ({ ...row }));
  const from = before?.rank ?? answer.me?.rank ?? null;
  const shown = line.rank !== null && line.rank <= limit;
  if (shown && !mine) {
    return null;
  }
  for (const row of rows) {
    if (row.rank === null) {
      continue;
    }
    // the rows below where the player stood move up one; those from their new place on, down one
    row.rank -= from !== null && row.rank > from ? 1 : 0;
    row.rank += line.rank !== null && row.rank >= line.rank ? 1 : 0;
  }
  if (shown) {
    const row = { ...mine, rank: line.rank, value: line.best, me: true };
    delete row.rankOver;
    if (outcome.keys) {
      row.keys = { ...outcome.keys };
    }
    rows.push(row);
    rows.sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity));
  }
  return {
    ...answer,
    rows: rows.slice(0, limit),
    me,
    around: shown ? [] : (outcome.neighbours ?? []).map((row) => ({ ...row })),
  };
}

/** What one site remembers of its boards (site.js). `now` is the site's clock. */
export class Snapshots {
  /** @param {() => number} now */
  constructor(now) {
    this.now = now;
    /** by listId: when it was read, the rows it was asked for, the answer @type {Map<string, { at: number, limit: number, answer: any }>} */
    this.lists = new Map();
    /** when each read of the last minute went @type {number[]} */
    this.reads = [];
    /** each board's last prefetch, read as its run started @type {Map<string, any>} */
    this.prefetches = new Map();
  }

  /** Whether a read may go now, counting it when it may: READS_PER_MINUTE in any minute. */
  spend() {
    const at = this.now();
    this.reads = this.reads.filter((sent) => at - sent < MINUTE_MS);
    if (this.reads.length >= READS_PER_MINUTE) {
      return false;
    }
    this.reads.push(at);
    return true;
  }

  /**
   * A list kept, as an answer: its first `limit` rows, how old it is, and that no read was sent for it. `fresh`
   * asks for one read less than SNAPSHOT_MS ago that holds `limit` rows; else any kept is given. Null when none.
   * @param {string} id @param {number} limit @param {{ fresh?: boolean }} [options]
   */
  given(id, limit, { fresh = false } = {}) {
    const kept = this.lists.get(id);
    const age = kept ? this.now() - kept.at : Infinity;
    if (!kept || (fresh && (kept.limit < limit || age >= SNAPSHOT_MS))) {
      return null;
    }
    const answer = plain(kept.answer);
    if (answer.view !== "me") {
      answer.rows = answer.rows.slice(0, limit);
    }
    return { ...answer, age, cached: true };
  }

  /** Keeps a list just read, and gives it as an answer. @param {string} id @param {number} limit @param {any} answer */
  keep(id, limit, answer) {
    this.lists.delete(id);
    this.lists.set(id, { at: this.now(), limit, answer: plain(answer) });
    for (const oldest of this.lists.keys()) {
      if (this.lists.size <= KEPT) {
        break;
      }
      this.lists.delete(oldest);
    }
    return { ...answer, age: 0, cached: false };
  }

  /** Forgets every list and prefetch: who plays changed, so whose rows are `me` did. */
  forget() {
    this.lists.clear();
    this.prefetches.clear();
  }

  /** @param {any} prefetch a run's prefetch, read (values.js), or null */
  prefetched(prefetch) {
    if (prefetch) {
      this.prefetches.set(prefetch.board, plain(prefetch));
    }
  }

  /**
   * Puts the player's own result into the board's lists: a world list of the outcome's sub-board and period gets
   * their row at its new place; any other list of that sub-board is forgotten, to be read when next asked for.
   * @param {string} key @param {any} outcome a board's outcome (`{ rank, best, hidden, dims?, periods?, keys?, neighbours? }`)
   */
  own(key, outcome) {
    const sub = outcome.dims ? dimsKey(outcome.dims) : null;
    for (const [id, kept] of this.lists) {
      const answer = kept.answer;
      if (!id.startsWith(`${key}|`) || (sub !== null && dimsKey(answer.dims) !== sub)) {
        continue;
      }
      const line = answer.period === "all" ? outcome : outcome.periods?.[answer.period];
      const told = sub !== null || Object.keys(answer.dims).length === 0;
      const merged =
        told && line && !outcome.hidden && answer.view === "world"
          ? withOwn(answer, kept.limit, line, outcome)
          : null;
      if (merged) {
        kept.answer = merged;
      } else {
        this.lists.delete(id);
      }
    }
  }

  /**
   * Where `entry` would stand on a board among the rows known (its lists kept and its last prefetch), with the
   * player's own row left out: `{ rank, atMost, passed, next, known }`. `rank` is its place when the rows around it
   * are known, else null; `atMost` the place of the best row it beats; `passed` how many known rows it beats;
   * `next` the nearest row still ahead; `known` how many rows there were to compare with.
   * @param {string} key @param {{ sort: { name: string, better: string }[], dims: Record<string, string[]> } | null} board
   * @param {unknown} entry @param {{ period?: string, dims?: Record<string, string> }} [options]
   */
  place(key, board, entry, { period = "all", dims } = {}) {
    const none = { rank: null, atMost: null, passed: 0, next: null, known: 0 };
    const mine = board?.sort?.length ? entryKeys(board.sort, entry) : null;
    if (!board || !mine) {
      return none;
    }
    const given = /** @type {Record<string, string | number | undefined>} */ (
      isObject(dims) ? dims : {}
    );
    /** @type {Record<string, string>} */
    const own = {};
    for (const [name, values] of Object.entries(board.dims ?? {})) {
      own[name] = String(given[name] ?? values[0]);
    }
    const sub = dimsKey(own);
    const found = [];
    let me = null;
    for (const [id, kept] of this.lists) {
      const answer = kept.answer;
      if (id.startsWith(`${key}|`) && answer.period === period && dimsKey(answer.dims) === sub) {
        found.push(...answer.rows, ...answer.around);
        me ??= answer.me?.rank ?? null;
      }
    }
    const prefetch = this.prefetches.get(key);
    if (prefetch && period === "all" && dimsKey(prefetch.dims) === sub) {
      found.push(...prefetch.top, ...prefetch.ahead);
      me ??= prefetch.me?.rank ?? null;
    }
    const seen = new Set();
    const rows = [];
    for (const row of found) {
      const name = row.uid ?? `${row.rank}:${row.name}`;
      if (row.me || row.rank === null || seen.has(name)) {
        continue;
      }
      seen.add(name);
      // the place a row has once the player's own row is taken out of the board
      rows.push({ row, at: row.rank - (me !== null && me < row.rank ? 1 : 0) });
    }
    rows.sort((a, b) => a.at - b.at);
    const beaten = rows.filter(
      ({ row }) => ranksBefore(board.sort, mine, rowKeys(board.sort, row)) > 0,
    );
    const ahead = rows.filter((known) => !beaten.includes(known));
    const next = ahead.at(-1) ?? null;
    const first = beaten[0] ?? null;
    const sure = first !== null && (next ? next.at === first.at - 1 : first.at === 1);
    return {
      rank: sure ? first.at : null,
      atMost: first ? first.at : null,
      passed: beaten.length,
      next: next ? plain(next.row) : null,
      known: rows.length,
    };
  }
}
