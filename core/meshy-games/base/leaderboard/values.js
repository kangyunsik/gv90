// What a run hands in and what the page answers, checked on the game's side (protocol.md, "Leaderboards"). Each
// board's entry is a number, or `{ value | keys, dims?, meta? }`: its sort keys, the dims of the sub-board it goes on
// (the board's own, given at the end), and its display columns. It goes on the wire as a plain number when the board
// has one sort key, no dims and no columns given, else as `{ keys, dims?, meta? }`; anything the page would refuse is
// refused here first, as `invalid`.

// The names a declaration may use (the SDK's declaration rules, tools side: test/base-leaderboard keeps them equal).
/** A board's key. */
export const BOARD_KEY = /^[a-z0-9][a-z0-9-]{0,31}$/;
/** A sort key's, a dim's or a column's name. */
export const NAME = /^[a-z][a-z0-9_]{0,15}$/;
/** A dim's value. */
export const DIM_VALUE = /^[A-Za-z0-9_.-]{1,32}$/;
export const BETTER = ["higher", "lower"];
export const PERIODS = ["all", "day", "week"];
/** At most this many boards in one run's results, as meshyd takes them. */
export const RESULTS_MAX = 8;
/** At most this many dims a run names (a superset of what its boards declare: each board reads its own). */
export const RUN_DIMS_MAX = 16;
export const QUERY_DIMS_MAX = 100;
export const UIDS_MAX = 16;
/** A list of a board (`board.entries`): the world's top, or the visitor's place. */
export const VIEWS = ["world", "me"];
/** How many rows a list gives: LIST_ROWS unless asked, at most LIST_MAX (meshyd's top is 50). */
export const LIST_ROWS = 10;
export const LIST_MAX = 50;
/** A per-game player id (`player.uid` in a room): 22 base64url characters today. */
export const UID = /^[A-Za-z0-9_-]{1,64}$/;
/** Why a run, a score or a read did not go through. A reason the game does not know means the same: not handed in. */
export const REASONS = [
  "sign-in",
  "no-run",
  "rejected",
  "limited",
  "unavailable",
  "error",
  "timeout",
  "room",
  "duplicate",
  "invalid",
  "not-counted",
];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const isInt = (v) => Number.isSafeInteger(v);
const rounded = (v) => (typeof v === "number" ? Math.round(v) : NaN);

/**
 * A run's dims as the page takes them, `{ name: "value" }`, or null when malformed: names are dim names, values are
 * 1 to 32 letters, digits, `_`, `.` or `-` (a whole number is taken as its digits). Absent: `{}`.
 */
export function readDims(dims) {
  if (dims === undefined || dims === null) {
    return {};
  }
  if (!isObject(dims)) {
    return null;
  }
  const entries = Object.entries(dims);
  if (entries.length > RUN_DIMS_MAX) {
    return null;
  }
  const out = {};
  for (const [name, value] of entries) {
    const text = isInt(value) ? String(value) : value;
    if (!NAME.test(name) || typeof text !== "string" || !DIM_VALUE.test(text)) {
      return null;
    }
    out[name] = text;
  }
  return out;
}

/** The dims of `dims` a board declares, and which it lacks or has a value of it does not declare. */
export function boardDims(declared, dims) {
  const own = {};
  const missing = [];
  const unknown = [];
  for (const [name, values] of Object.entries(declared ?? {})) {
    if (!Object.hasOwn(dims, name)) {
      missing.push(name);
    } else if (!values.includes(dims[name])) {
      unknown.push(name);
    } else {
      own[name] = dims[name];
    }
  }
  return { own, missing, unknown };
}

/** A board's dims_key: its own dims sorted by name, `name:value` joined by `,`; "" for a board without dims. */
export function dimsKey(own) {
  return Object.keys(own)
    .sort()
    .map((name) => `${name}:${own[name]}`)
    .join(",");
}

/**
 * One board's entry as it goes on the wire, `{ value }`, or `{ reason }` when the page would refuse it: `invalid`
 * (not a number, NaN or infinite, a plain number or `value` for a board of several sort keys, a key the board does
 * not sort by or one it lacks, a dim it declares missing or of a value it does not declare, a column it does not
 * declare, a column value of the wrong type), or `unavailable` when it needs the object form and the page does not
 * read it (no `keys` feature). Numbers are rounded to whole numbers; dims the board does not declare are left out.
 */
export function wireValue(board, entry, { keys: objectForm = true } = {}) {
  const names = board.sort.map((key) => key.name);
  const value = typeof entry === "number" ? { value: entry } : entry;
  if (!isObject(value)) {
    return { reason: "invalid" };
  }
  for (const field of Object.keys(value)) {
    if (!["value", "keys", "dims", "meta"].includes(field)) {
      return { reason: "invalid" };
    }
  }
  if ((value.value === undefined) === (value.keys === undefined)) {
    return { reason: "invalid" };
  }
  const keys = {};
  if (value.value !== undefined) {
    const n = rounded(value.value);
    if (names.length !== 1 || !isInt(n)) {
      return { reason: "invalid" };
    }
    keys[names[0]] = n;
  } else {
    if (!isObject(value.keys)) {
      return { reason: "invalid" };
    }
    for (const name of Object.keys(value.keys)) {
      if (!names.includes(name)) {
        return { reason: "invalid" };
      }
    }
    for (const name of names) {
      const n = rounded(value.keys[name]);
      if (!isInt(n)) {
        return { reason: "invalid" };
      }
      keys[name] = n;
    }
  }
  /** @type {Record<string, string> | null} */
  let dims = null;
  if (Object.keys(board.dims).length > 0 || value.dims !== undefined) {
    const read = readDims(value.dims);
    if (!read) {
      return { reason: "invalid" };
    }
    const { own, missing, unknown } = boardDims(board.dims, read);
    if (missing.length > 0 || unknown.length > 0) {
      return { reason: "invalid" };
    }
    if (Object.keys(own).length > 0) {
      dims = own;
    }
  }
  /** @type {Record<string, unknown> | null} */
  let meta = null;
  if (value.meta !== undefined) {
    if (!isObject(value.meta)) {
      return { reason: "invalid" };
    }
    /** @type {Record<string, unknown>} */
    const columns = {};
    meta = columns;
    for (const [column, raw] of Object.entries(value.meta)) {
      const type = Object.hasOwn(board.columns, column) ? board.columns[column] : undefined;
      if (type === undefined) {
        return { reason: "invalid" };
      }
      if (type === "int") {
        const n = rounded(raw);
        if (!isInt(n)) {
          return { reason: "invalid" };
        }
        columns[column] = n;
      } else if (type === "bool") {
        if (typeof raw !== "boolean") {
          return { reason: "invalid" };
        }
        columns[column] = raw;
      } else if (type === "enum") {
        if (typeof raw !== "string" || raw.length === 0 || Array.from(raw).length > 32) {
          return { reason: "invalid" };
        }
        columns[column] = raw;
      } else {
        // a column type newer than this SDK: the page checks it
        if (!["string", "number", "boolean"].includes(typeof raw)) {
          return { reason: "invalid" };
        }
        columns[column] = raw;
      }
    }
    if (Object.keys(columns).length === 0) {
      meta = null;
    }
  }
  if (names.length === 1 && meta === null && dims === null) {
    return { value: keys[names[0]] };
  }
  if (!objectForm) {
    return { reason: "unavailable" };
  }
  return { value: { keys, ...(dims ? { dims } : {}), ...(meta ? { meta } : {}) } };
}

/**
 * A run's results as they go on the wire, `{ results, refused }`: each board the page lists (`boards`, by key) with
 * its entry checked (wireValue); boards the page does not list are refused as `unavailable`. `undefined` entries are
 * skipped. `null` when `results` is no object or names over RESULTS_MAX boards.
 */
export function wireResults(results, boards, { keys = true } = {}) {
  if (!isObject(results)) {
    return null;
  }
  const entries = Object.entries(results).filter(([, value]) => value !== undefined);
  if (entries.length > RESULTS_MAX) {
    return null;
  }
  const out = {};
  const refused = {};
  for (const [key, value] of entries) {
    const board = BOARD_KEY.test(key) ? boards.get(key) : undefined;
    if (!board) {
      refused[key] = "unavailable";
      continue;
    }
    const wire = wireValue(board, value, { keys });
    if (wire.reason) {
      refused[key] = wire.reason;
    } else {
      out[key] = wire.value;
    }
  }
  return { results: out, refused };
}

// ---------------------------------------------------------------------------------------------------------- answers

const isRank = (v) => v === null || (isInt(v) && v >= 1);
const isIntMap = (v) => isObject(v) && Object.values(v).every(isInt);
const isStringMap = (v) => isObject(v) && Object.values(v).every((x) => typeof x === "string");

/** A row of a board as the page sends it (`Row`), or null: `{ rank, rankOver?, name, avatarUrl, value, keys?, meta?, achievedAt, verified, uid, me? }`. */
export function readRow(row) {
  if (!isObject(row) || !isRank(row.rank) || typeof row.name !== "string") {
    return null;
  }
  if (!(row.value === null || isInt(row.value))) {
    return null;
  }
  const out = {
    rank: row.rank,
    name: row.name,
    avatarUrl: typeof row.avatarUrl === "string" ? row.avatarUrl : null,
    value: row.value,
    achievedAt: typeof row.achievedAt === "string" ? row.achievedAt : null,
    verified: row.verified === true,
    uid: typeof row.uid === "string" ? row.uid : null,
  };
  if (isInt(row.rankOver)) {
    out.rankOver = row.rankOver;
  }
  if (isIntMap(row.keys)) {
    out.keys = { ...row.keys };
  }
  if (isObject(row.meta)) {
    out.meta = { ...row.meta };
  }
  if (row.me === true) {
    out.me = true;
  }
  return out;
}

/** A player's standing on a board (`Entry`), or null: `{ rank, rankOver?, best, keys?, achievedAt, hidden, pending? }`. */
export function readEntry(entry) {
  if (
    !isObject(entry) ||
    !isRank(entry.rank) ||
    !(entry.best === null || isInt(entry.best)) ||
    typeof entry.hidden !== "boolean"
  ) {
    return null;
  }
  const out = {
    rank: entry.rank,
    best: entry.best,
    achievedAt: typeof entry.achievedAt === "string" ? entry.achievedAt : null,
    hidden: entry.hidden,
  };
  if (isInt(entry.rankOver)) {
    out.rankOver = entry.rankOver;
  }
  if (isIntMap(entry.keys)) {
    out.keys = { ...entry.keys };
  }
  if (typeof entry.pending === "boolean") {
    out.pending = entry.pending;
  }
  return out;
}

const rows = (list, max) =>
  Array.isArray(list) ? list.slice(0, max).map(readRow).filter(Boolean) : [];

/** What the page read for a run as it started (`started.prefetch`), or null: `{ board, dims, period, me, ahead, top }`. */
export function readPrefetch(prefetch) {
  if (!isObject(prefetch) || typeof prefetch.board !== "string") {
    return null;
  }
  const me = prefetch.me === null || prefetch.me === undefined ? null : readEntry(prefetch.me);
  return {
    board: prefetch.board,
    dims: isStringMap(prefetch.dims) ? { ...prefetch.dims } : {},
    period: typeof prefetch.period === "string" ? prefetch.period : "all",
    me,
    ahead: me ? rows(prefetch.ahead, 5) : [],
    top: rows(prefetch.top, 3),
  };
}

/** A `listed` read for the request it answers (board.js), or null when malformed. */
export function readListed(data, { view, period, dims, limit }) {
  if (!data.ok) {
    return data.ok === false && isReason(data.reason) ? { ok: false, reason: data.reason } : null;
  }
  if (data.ok !== true || !Array.isArray(data.rows)) {
    return null;
  }
  return {
    ok: true,
    view,
    period,
    dims: { ...dims },
    rows: rows(data.rows, view === "me" ? 7 : limit),
    me: isObject(data.me) ? readEntry(data.me) : null,
    around: view === "me" ? [] : rows(data.around, 7),
  };
}

/**
 * Where a run left the player on one board (`scored.boards[key]`, `room-scored.boards[key]`), or null when its core
 * is malformed: `{ rank, best, improved, hidden }` and what else the page sent of `rankOver`, `keys`, `dims`,
 * `periods`, `neighbours`, `pending`, `verified`.
 */
export function readOutcome(outcome) {
  if (
    !isObject(outcome) ||
    !isRank(outcome.rank) ||
    !(outcome.best === null || isInt(outcome.best))
  ) {
    return null;
  }
  if (typeof outcome.improved !== "boolean" || typeof outcome.hidden !== "boolean") {
    return null;
  }
  const out = {
    rank: outcome.rank,
    best: outcome.best,
    improved: outcome.improved,
    hidden: outcome.hidden,
  };
  if (isInt(outcome.rankOver)) {
    out.rankOver = outcome.rankOver;
  }
  if (isIntMap(outcome.keys)) {
    out.keys = { ...outcome.keys };
  }
  if (isStringMap(outcome.dims)) {
    out.dims = { ...outcome.dims };
  }
  if (isObject(outcome.periods)) {
    out.periods = {};
    for (const [period, line] of Object.entries(outcome.periods)) {
      if (isObject(line) && isRank(line.rank) && (line.best === null || isInt(line.best))) {
        out.periods[period] = { rank: line.rank, best: line.best };
      }
    }
  }
  if (Array.isArray(outcome.neighbours)) {
    out.neighbours = rows(outcome.neighbours, 5);
  }
  if (typeof outcome.pending === "boolean") {
    out.pending = outcome.pending;
  }
  if (typeof outcome.verified === "boolean") {
    out.verified = outcome.verified;
  }
  return out;
}

/** Each board's outcome, by key; null when any is malformed. */
export function readOutcomes(boards) {
  if (boards === undefined) {
    return {};
  }
  if (!isObject(boards)) {
    return null;
  }
  const out = {};
  for (const [key, value] of Object.entries(boards)) {
    const outcome = BOARD_KEY.test(key) ? readOutcome(value) : null;
    if (!outcome) {
      return null;
    }
    out[key] = outcome;
  }
  return out;
}

/** `{ [key]: reason }` of the boards a run's results were refused on, keeping only well-formed entries. */
export function readRefused(refused) {
  if (!isObject(refused)) {
    return {};
  }
  return Object.fromEntries(
    Object.entries(refused).filter(
      ([key, reason]) =>
        BOARD_KEY.test(key) &&
        typeof reason === "string" &&
        reason.length > 0 &&
        reason.length <= 100,
    ),
  );
}

export const isReason = (reason) =>
  typeof reason === "string" && reason.length > 0 && reason.length <= 100;
