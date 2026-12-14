// A board, as a game holds it (README.md): `site.leaderboard(key)`. It starts runs on itself, reads itself by dims or
// by players, lists its rows for the board the game draws (kept a minute: snapshot.js), says where a value would
// stand among them, gives the player's own results on this device, and tells the game what came of its runs later
// (`onResult`). A page around may show a game's boards too, in its own way; nothing here asks it to.
import {
  BOARD_KEY,
  LIST_MAX,
  LIST_ROWS,
  QUERY_DIMS_MAX,
  UID,
  UIDS_MAX,
  VIEWS,
  boardDims,
  readDims,
  readEntry,
  readListed,
  readRow,
} from "./values.js";
import { listId } from "./snapshot.js";

/** `board.query` and `board.entries` settle to `timeout` when no answer came within this long. */
export const QUERY_TIMEOUT_MS = 5000;

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const plain = (value) => JSON.parse(JSON.stringify(value));
const refuse = (reason) => Promise.resolve({ ok: false, reason });

/** A `queried` from the page, read: `{ ok: true, entries }`, `{ ok: true, players }` or `{ ok: false, reason }`; null when malformed. */
export function readQueried(data) {
  if (typeof data.ok !== "boolean") {
    return null;
  }
  if (!data.ok) {
    return typeof data.reason === "string" && data.reason.length > 0 && data.reason.length <= 100
      ? { ok: false, reason: data.reason }
      : null;
  }
  if (Array.isArray(data.entries)) {
    const entries = [];
    for (const entry of data.entries) {
      if (!isObject(entry) || !isObject(entry.dims) || typeof entry.dimsKey !== "string") {
        return null;
      }
      entries.push({
        dims: { ...entry.dims },
        dimsKey: entry.dimsKey,
        me: entry.me === null || entry.me === undefined ? null : readEntry(entry.me),
        top: entry.top === null || entry.top === undefined ? null : readRow(entry.top),
      });
    }
    return { ok: true, entries };
  }
  if (isObject(data.players)) {
    const players = {};
    for (const [uid, entry] of Object.entries(data.players)) {
      players[uid] = entry === null ? null : readEntry(entry);
    }
    return { ok: true, players };
  }
  return null;
}

/**
 * A list of the board `key`'s rows (`list`), for the site `core`: `request` is `{ view, period, limit, dims }`.
 * @param {any} core @param {string} key @param {any} request
 */
function listBoard(core, key, request) {
  const board = core.leaderboard()?.boards.get(key) ?? null;
  if (!board || !core.has("list")) {
    return refuse("unavailable");
  }
  if (!isObject(request)) {
    return refuse("invalid");
  }
  const { view = "world", period = "all", limit = LIST_ROWS, dims } = request;
  const read = readDims(dims);
  const sub = read && boardDims(board.dims, read);
  const known = VIEWS.includes(view) && board.periods.includes(period);
  const sized = view === "me" || (Number.isInteger(limit) && limit >= 1 && limit <= LIST_MAX);
  if (!known || !sized || !sub || sub.unknown.length > 0) {
    return refuse("invalid");
  }
  // a list shows a whole sub-board: each dim not given is its first value, where the page's panel opens
  for (const name of sub.missing) {
    sub.own[name] = board.dims[name][0];
  }
  const message = { board: key, view, period };
  if (view !== "me") {
    message.limit = limit;
  }
  if (Object.keys(sub.own).length > 0) {
    message.dims = sub.own;
  }
  const asked = { view, period, dims: sub.own, limit };
  // a list read less than a minute ago is given again, and nothing is asked of the page
  const id = listId(key, view, period, sub.own);
  const held = view === "me" ? 0 : limit;
  const kept = core.snapshots.given(id, held, { fresh: true });
  if (kept) {
    return Promise.resolve(kept);
  }
  return core
    .read(`${key}|${view}`, "list", message, (data) => readListed(data, asked))
    .then((answer) => {
      if (answer.ok) {
        return core.snapshots.keep(id, held, answer);
      }
      // past the reads a load may send, or the page's own: what is kept, however old
      return (answer.reason === "limited" && core.snapshots.given(id, held)) || answer;
    });
}

/** Makes the board `key` for the site `core` (site.js). */
export function createBoard(core, key) {
  if (typeof key !== "string" || !BOARD_KEY.test(key)) {
    throw new TypeError(
      `site.leaderboard takes a board's key from the game's declaration: lowercase letters, digits and -, at most 32 (got ${JSON.stringify(key)})`,
    );
  }
  const listeners = new Set();
  const info = () => core.leaderboard()?.boards.get(key) ?? null;

  function query(request = {}, options = {}) {
    const leaderboard = core.leaderboard();
    const board = leaderboard?.boards.get(key);
    if (!board) {
      return refuse("unavailable");
    }
    if (!isObject(request)) {
      return refuse("invalid");
    }
    const message = { board: key };
    const period = request.period ?? options.period;
    if (period !== undefined) {
      if (!board.periods.includes(period)) {
        return refuse("invalid");
      }
      message.period = period;
    }
    if (request.uids !== undefined) {
      if (!leaderboard.features.includes("players")) {
        return refuse("unavailable");
      }
      const uids = Array.isArray(request.uids) ? [...new Set(request.uids)] : null;
      if (
        !uids ||
        uids.length < 1 ||
        uids.length > UIDS_MAX ||
        !uids.every((uid) => typeof uid === "string" && UID.test(uid))
      ) {
        return refuse("invalid");
      }
      message.uids = uids;
      // players are read on one sub-board: `dims` is then one dims object, not a list
      if (request.dims !== undefined) {
        const read = isObject(request.dims) ? readDims(request.dims) : null;
        if (!read) {
          return refuse("invalid");
        }
        const { own, missing, unknown } = boardDims(board.dims, read);
        if (missing.length > 0 || unknown.length > 0) {
          return refuse("invalid");
        }
        message.dims = [own];
      }
    } else {
      if (!leaderboard.features.includes("query")) {
        return refuse("unavailable");
      }
      if (request.dims !== undefined) {
        if (
          !Array.isArray(request.dims) ||
          request.dims.length < 1 ||
          request.dims.length > QUERY_DIMS_MAX
        ) {
          return refuse("invalid");
        }
        const list = [];
        // each entry names a whole sub-board: every dim the board declares, with a value it declares
        for (const dims of request.dims) {
          const read = readDims(dims);
          if (!read) {
            return refuse("invalid");
          }
          const { own, missing, unknown } = boardDims(board.dims, read);
          if (missing.length > 0 || unknown.length > 0) {
            return refuse("invalid");
          }
          list.push(own);
        }
        message.dims = list;
      }
    }
    return core.read(key, "query", message, readQueried);
  }

  /** @param {{ view?: string, period?: string, limit?: number, dims?: Record<string, string> }} [request] */
  const entries = (request = {}) => listBoard(core, key, request);

  const api = {
    key,
    /** The board as the page registered it (`{ key, title, run, aggregate, sort, dims, columns, periods, verifiedOnly }`), or null when it lists no such board. */
    get info() {
      const board = info();
      return board ? plain(board) : null;
    },
    /**
     * Whether runs on this board count here: the page lists it and takes scores (in a room, the room's server records
     * them, and the page reads them back). A board that takes verified scores only is not available to page runs,
     * but stays readable (`query`, `entries`).
     */
    get available() {
      const leaderboard = core.leaderboard();
      const board = leaderboard?.boards.get(key);
      if (!board || leaderboard.submit === "off") {
        return false;
      }
      return leaderboard.submit === "room" || !board.verifiedOnly;
    },
    /**
     * A run, at once (README.md). `{ dims }` says which of this board's sub-boards to read for the prefetch;
     * the dims each board's entry goes on are given at `run.end`. One run may score every board.
     */
    start(options = {}) {
      return core.startRun({ primary: key, dims: isObject(options) ? options.dims : undefined });
    },
    /** What came of this board's runs later: a guest's run once they signed in, a room's match once meshyd has it. Returns off(). */
    onResult(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("board.onResult takes a function, (result) => …");
      }
      listeners.add(callback);
      return () => listeners.delete(callback);
    },
    /** Reads this board: `{ dims: [...] }` (each dims' top row and the visitor's entry), `{ uids: [...] }` (players by uid), or `{}` for every dims. */
    query,
    /** Whether `entries` reads this board: the page lists it and its rows. */
    get listable() {
      return Boolean(info()) && core.has("list");
    },
    /**
     * This board's rows for a board the game draws (README.md): `{ view, period, limit, dims }`; never throws. An
     * answer says how old it is (`age`, in ms) and whether it was given from what is kept (`cached`).
     */
    entries,
    /**
     * Where an entry (a number, or `{ keys }`) would stand among the rows known of this board, worked out here and
     * never read: `{ rank, atMost, passed, next, known }` (snapshot.js). `{ period, dims }` name the list.
     */
    place: (entry, options = {}) =>
      core.snapshots.place(key, core.boardInfo(key), entry, isObject(options) ? options : {}),
    /** The player's own results on this device, never sent: `{ best, runs }`; `{ dims }` names a sub-board. */
    local: (options = {}) => core.local(key, isObject(options) ? options.dims : undefined),
  };

  return {
    api,
    /** Tells this board's listeners a result that came later. */
    tell(result) {
      for (const listener of listeners) {
        try {
          listener(plain(result));
        } catch (error) {
          core.fail(`a leaderboard's onResult callback threw (${key})`, error);
        }
      }
    },
  };
}
