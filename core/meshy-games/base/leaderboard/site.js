// The page a game runs in, as its leaderboards hold it (README.md): one per window, made by meshySite() (index.js). It
// asks the page what it offers of leaderboards (`meshy-games:caps`), and gives the game its boards: runs started and
// handed in, reads, a room's results. Outside a page that answers (the game opened on its own, a preview, a LAN room,
// a page that does not speak this) nothing more is posted and every board is unavailable; the game plays on either way.
import { QUERY_TIMEOUT_MS, createBoard } from "./board.js";
import { BOARD, CAPS, Channel, MIN_GAP_MS, PROTOCOL, isId } from "./channel.js";
import { Local, declaredBoards } from "./local.js";
import { Snapshots } from "./snapshot.js";
import { readCaps } from "./context.js";
import { CONTEXT_WAIT_MS, createRun } from "./run.js";
import { BOARD_KEY, RESULTS_MAX, isReason, readOutcomes } from "./values.js";

export const SDK_NAME = "meshy-game-sdk";
/** The package's version (package.json). */
export const SDK_VERSION = "1.3.0";
/** What `caps` `ask` says as `sdk`: the page passes it on to meshyd with each run it hands in. */
export const SDK_ID = `${SDK_NAME}/${SDK_VERSION}`;
/** How many of the messages heard and said the state keeps, for checks. */
const KEPT_MESSAGES = 40;
/**
 * How many runs are remembered, to match the page's answers to them: KEPT_RUNS, keeping
 * beyond that those still waiting for an answer (a guest's run until they sign in, one whose
 * answer is late), up to KEPT_RUNS_MAX.
 */
const KEPT_RUNS = 16;
const KEPT_RUNS_MAX = 64;

/**
 * What a board's listeners hear of a run's answer that came later.
 * @param {any} answer a `scored`, read
 * @param {string} key the board
 * @param {string} run the run's id
 */
function lateResult(answer, key, run) {
  const base = { source: "page", late: true, run };
  if (!answer.ok) {
    return { ok: false, ...base, reason: answer.reason };
  }
  if (Object.hasOwn(answer.boards, key)) {
    return { ok: true, ...base, ...answer.boards[key] };
  }
  const reason = Object.hasOwn(answer.refused, key) ? answer.refused[key] : "rejected";
  return { ok: false, ...base, reason };
}

/** @param {any} data a `room-scored` */
function readMatch(data) {
  const match = data.match;
  if (!match || typeof match.id !== "string") {
    return null;
  }
  return typeof match.endedAt === "string" || Number.isFinite(match.endedAt)
    ? { id: match.id, endedAt: match.endedAt }
    : null;
}

const browserTimers = {
  /** @param {() => void} fn @param {number} ms */
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  /** @param {any} timer */
  clearTimeout: (timer) => clearTimeout(timer),
};
/** @param {any} value */
const plain = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));

/**
 * What the site tells runs and boards: the page as it is now, and how to reach it.
 * @param {Site} site
 */
function coreOf(site) {
  return {
    now: site.now,
    timers: site.timers,
    channel: site.channel,
    /** @param {string} message @param {unknown} [error] */
    fail: (message, error) => site.fail(message, error),
    leaderboard: () => site.leaderboard(),
    /** @param {string} feature */
    has: (feature) => Boolean(site.leaderboard()?.features.includes(feature)),
    /** @param {string} prefix */
    nextId: (prefix) => `${prefix}${++site.seq}`,
    nextRunId: () => `r${++site.seq}-${site.salt}`,
    /** When the next run message may go: a second after the last. */
    runSlot() {
      const at = Math.max(site.now(), site.lastRunAt + MIN_GAP_MS);
      site.lastRunAt = at;
      return at;
    },
    /** @param {string} primary */
    verdict: (primary) => site.verdict(primary),
    /** @param {{ primary: string, dims?: unknown }} options */
    startRun: (options) => site.startRun(options),
    /** @param {string} gate @param {string} op @param {Record<string, unknown>} fields @param {(data: any) => any} read */
    read: (gate, op, fields, read) => site.read(gate, op, fields, read),
    /**
     * A result that came later, for each board in `keys`: a late `scored`, or one slower than the
     * score's timeout.
     * @param {string[]} keys @param {any} answer @param {string} runId
     */
    deliver(keys, answer, runId) {
      for (const key of keys) {
        site.tell(key, lateResult(answer, key, runId));
      }
    },
    changed: () => site.summarize(),
    snapshots: site.snapshots,
    /** A board as the page lists it, or as the game's own declaration gives it where no page does; else null. @param {string} key */
    boardInfo: (key) => site.leaderboard()?.boards.get(key) ?? site.declared.get(key) ?? null,
    /** A run as it ends, with what the game handed in. @param {any} run @param {unknown} results */
    ended: (run, results) => site.ended(run, results),
    /** A run's answer. @param {any} run @param {any} result */
    answered: (run, result) => site.answered(run, result),
    /** @param {string} key @param {Record<string, unknown>} [dims] */
    local: (key, dims) => site.local.read(key, dims),
  };
}

/**
 * One window's site: what the page told, and the runs, boards and reads in flight.
 */
class Site {
  /**
   * @param {{ win: any, now: () => number, timers: typeof browserTimers, declaration?: unknown }} options
   */
  constructor({ win, now, timers, declaration }) {
    this.win = win;
    this.now = now;
    this.timers = timers;
    /** the lists kept, the reads a load may send, where a value would stand (snapshot.js) */
    this.snapshots = new Snapshots(now);
    /** the player's own results on this device (local.js) */
    this.local = new Local({ win });
    /** the game's own boards, where it gave its declaration: how each ranks, for where no page lists them */
    this.declared = declaredBoards(declaration);
    this.created = now();
    this.salt = Math.floor(Math.random() * 36 ** 6).toString(36);
    this.seq = 0;
    this.retired = false;
    /** the page's last tell, read (readCaps), or null before one @type {any} */
    this.caps = null;
    this.lastRunAt = -Infinity;
    this.lastRoomEndedAt = -Infinity;
    /** a room's match ended before the page's first tell: its ask goes once the page has told */
    this.roomEndedLater = false;
    /** @type {any} */
    this.lastRun = null;
    /** @type {any} */
    this.deadline = null;
    /** the wait for the page's first tell is over: a timer's own clock may run a little ahead of `now`, so it says so */
    this.waitOver = false;
    /** @type {Map<string, any>} */
    this.runs = new Map();
    /** @type {Set<any>} */
    this.waiting = new Set();
    /** @type {Map<string, any>} */
    this.boards = new Map();
    /** reads waiting for their answers, by id @type {Map<string, { resolve: (answer: any) => void, timer: any, op: string, read: (data: any) => any }>} */
    this.queries = new Map();
    /** per board (and list view): { lastAt, pending: Map(same → promise) } @type {Map<string, { lastAt: number, pending: Map<string, Promise<any>> }>} */
    this.queryGates = new Map();
    /** @type {Set<(context: any) => void>} */
    this.contextListeners = new Set();
    /** The site's state as a game may read it, for checks (`site.state`, `__meshyLeaderboards`). */
    this.state = {
      sdk: SDK_ID,
      framed: false,
      /** the page's origin, pinned by its first tell @type {string | null} */
      origin: null,
      /** @type {any} */
      context: null,
      /** @type {string | null} */
      submit: null,
      signedIn: false,
      /** @type {string[]} */
      features: [],
      /** @type {string[]} */
      boards: [],
      /** @type {any[]} */
      runs: [],
      /** @type {Record<string, any>} */
      results: {},
      /** @type {any[]} */
      heard: [],
      /** @type {any[]} */
      said: [],
      /** @type {string | null} */
      error: null,
    };
    this.channel = new Channel({
      win,
      now,
      onMessage: (/** @type {any} */ data) => this.hear(data),
      onSay: (/** @type {any} */ data) => this.keep(this.state.said, data),
    });
    this.state.framed = this.channel.framed;
    this.core = coreOf(this);
  }

  /** @param {any[]} list @param {any} data */
  keep(list, data) {
    const { type, v: _v, glb: _glb, image: _image, ...rest } = data;
    list.push({ at: Math.round(this.now()), type, ...plain(rest) });
    if (list.length > KEPT_MESSAGES) {
      list.splice(0, list.length - KEPT_MESSAGES);
    }
  }

  /** @param {string} message @param {unknown} [error] */
  fail(message, error) {
    this.state.error = message;
    console.error(`[meshy-game-sdk] ${message}`, ...(error ? [error] : []));
  }

  /** @param {(value: any) => void} fn @param {any} value @param {string} what */
  call(fn, value, what) {
    try {
      fn(value);
    } catch (error) {
      this.fail(`${what} threw`, error);
    }
  }

  leaderboard() {
    return this.retired ? null : (this.caps?.leaderboard ?? null);
  }

  /**
   * What a run started on `primary` is, given the page now: `{ wait }`, `{ inert: reason }` or
   * `{ live }`.
   * @param {string} primary
   */
  verdict(primary) {
    if (!this.channel.framed || this.retired) {
      return { inert: "unavailable" };
    }
    if (!this.caps) {
      const waiting = !this.waitOver && this.now() - this.created < CONTEXT_WAIT_MS;
      return waiting ? { wait: true } : { inert: "unavailable" };
    }
    const page = this.caps.leaderboard;
    if (!page) {
      return { inert: "unavailable" };
    }
    if (page.submit === "room") {
      return { inert: "room" };
    }
    if (page.submit !== "on") {
      return { inert: "unavailable" };
    }
    const board = page.boards.get(primary);
    if (!board || board.verifiedOnly) {
      return { inert: "unavailable" };
    }
    return { live: true };
  }

  /** @param {string} key @param {any} result */
  tell(key, result) {
    if (result.ok) {
      this.own(key, result, result.run);
    }
    this.state.results[key] = result;
    this.boards.get(key)?.tell(result);
  }

  /**
   * Where a run left the player on a board: their row goes into the lists kept, and the run is marked on this
   * device as taken by the world's board.
   * @param {string} key @param {any} outcome @param {string} [run]
   */
  own(key, outcome, run) {
    this.snapshots.own(key, outcome);
    if (run && !outcome.hidden) {
      this.local.taken(key, run);
    }
  }

  /** A run as it ends: each board's entry is kept on this device. @param {any} run @param {unknown} results */
  ended(run, results) {
    const entries = results !== null && typeof results === "object" ? Object.entries(results) : [];
    for (const [key, entry] of entries.slice(0, RESULTS_MAX)) {
      if (BOARD_KEY.test(key)) {
        this.local.record(
          key,
          this.core.boardInfo(key)?.sort ?? null,
          entry,
          run.reserved,
          Date.now(),
        );
      }
    }
  }

  /** A run's answer: each board's outcome. @param {any} run @param {any} result */
  answered(run, result) {
    for (const [key, outcome] of Object.entries(result?.ok ? result.boards : {})) {
      this.own(key, outcome, run.reserved);
    }
  }

  summarize() {
    const page = this.leaderboard();
    const board = this.state;
    board.submit = page?.submit ?? null;
    board.signedIn = this.caps?.signedIn ?? false;
    board.features = page ? [...page.features] : [];
    board.boards = page ? [...page.boards.keys()] : [];
    board.runs = [...this.runs.values()].map((run) => run.summary());
  }

  /** @param {{ primary: string, dims?: unknown }} options */
  startRun({ primary, dims }) {
    // within a second of the last start, the run being played goes on (another board's start for
    // the same run, a quick restart), unless that run is inert (its board is one the page does
    // not take): a start on a board the page takes then gets a run of its own
    const last = this.lastRun;
    const going = last && !last.ended && last.mode !== "inert";
    if (going && this.now() - last.startedAt < MIN_GAP_MS) {
      return last.api;
    }
    const run = createRun(this.core, { primary, dims });
    this.lastRun = run;
    this.runs.set(run.reserved, run);
    for (const [id, kept] of this.runs) {
      if (this.runs.size <= KEPT_RUNS) {
        break;
      }
      if (kept.settled()) {
        this.runs.delete(id);
      }
    }
    while (this.runs.size > KEPT_RUNS_MAX) {
      this.runs.delete(/** @type {string} */ (this.runs.keys().next().value));
    }
    run.decide();
    if (run.mode === "waiting") {
      this.waitForTell(run);
    }
    this.summarize();
    return run.api;
  }

  /**
   * A run that waits for the page's first tell: it is decided once the tell comes, or
   * CONTEXT_WAIT_MS after the page was made without one.
   * @param {any} run
   */
  waitForTell(run) {
    this.waiting.add(run);
    if (this.deadline !== null) {
      return;
    }
    const decideAll = () => {
      this.deadline = null;
      this.waitOver = true;
      for (const pending of this.waiting) {
        pending.decide();
      }
      this.waiting.clear();
    };
    const wait = Math.max(0, this.created + CONTEXT_WAIT_MS - this.now());
    this.deadline = this.timers.setTimeout(decideAll, wait);
  }

  /**
   * A read, `query` or `list`: at most one a second for each `key` (a board, or a board's list
   * view), the same one pending answered once; `read` reads its answer.
   * @param {string} key @param {string} op @param {Record<string, unknown>} fields @param {(data: any) => any} read
   * @returns {Promise<any>}
   */
  read(key, op, fields, read) {
    const gate = this.queryGates.get(key) ?? { lastAt: -Infinity, pending: new Map() };
    this.queryGates.set(key, gate);
    const same = JSON.stringify(fields);
    const pending = gate.pending.get(same);
    if (pending) {
      return pending;
    }
    // a load's reads in any minute, all boards together: past them nothing is posted
    if (!this.snapshots.spend()) {
      return Promise.resolve({ ok: false, reason: "limited" });
    }
    const at = Math.max(this.now(), gate.lastAt + MIN_GAP_MS);
    gate.lastAt = at;
    const promise = new Promise((resolve) => {
      const go = () => {
        const id = this.core.nextId("q");
        if (!this.channel.post(BOARD, op, { id, ...fields })) {
          resolve({ ok: false, reason: "unavailable" });
          return;
        }
        const timer = this.timers.setTimeout(() => {
          this.queries.delete(id);
          resolve({ ok: false, reason: "timeout" });
        }, QUERY_TIMEOUT_MS);
        this.queries.set(id, { resolve, timer, op: op === "list" ? "listed" : "queried", read });
      };
      if (at <= this.now()) {
        go();
      } else {
        this.timers.setTimeout(go, at - this.now());
      }
    }).then((answer) => {
      gate.pending.delete(same);
      return answer;
    });
    gate.pending.set(same, promise);
    return promise;
  }

  /** @param {any} data a `meshy-games:board` message */
  hearBoard(data) {
    if (data.op === "room-scored") {
      this.roomScored(data);
      return;
    }
    if (!isId(data.id)) {
      return;
    }
    if (data.op === "started") {
      this.runs.get(data.id)?.onStarted(data);
    } else if (data.op === "scored") {
      this.runs.get(data.id)?.onScored(data);
    } else {
      const pending = this.queries.get(data.id);
      const answer = pending && pending.op === data.op ? pending.read(data) : null;
      if (!pending || !answer) {
        return;
      }
      this.queries.delete(data.id);
      this.timers.clearTimeout(pending.timer);
      pending.resolve(answer);
    }
  }

  /**
   * A room's match, once meshyd had it (`room-scored`): each board's listeners hear their own part.
   * @param {any} data
   */
  roomScored(data) {
    const id = data.id === null || data.id === undefined || isId(data.id);
    if (!id || typeof data.ok !== "boolean") {
      return;
    }
    const match = readMatch(data);
    const where = { source: "room", late: true, ...(match ? { match } : {}) };
    if (!data.ok) {
      if (!isReason(data.reason)) {
        return;
      }
      for (const key of this.boards.keys()) {
        this.tell(key, { ok: false, ...where, reason: data.reason });
      }
      return;
    }
    const outcomes = readOutcomes(data.boards);
    if (!outcomes) {
      return;
    }
    for (const [key, outcome] of Object.entries(outcomes)) {
      this.tell(key, { ok: true, ...where, ...outcome });
    }
  }

  /** @param {string} key */
  boardOf(key) {
    const known = this.boards.get(key);
    if (known) {
      return known.api;
    }
    const board = createBoard(this.core, key);
    this.boards.set(key, board);
    return board.api;
  }

  /**
   * Asks the page for the room's results; before the page's first tell, the ask waits for it (it
   * needs no ticket) and goes if the tell says this is a room's copy that delivers them.
   */
  roomEnded() {
    if (!this.caps && this.channel.framed && !this.retired) {
      this.roomEndedLater = true;
      return true;
    }
    return this.sendRoomEnded();
  }

  sendRoomEnded() {
    const page = this.leaderboard();
    if (!this.caps?.room || !page || !page.features.includes("room-results")) {
      return false;
    }
    if (this.now() - this.lastRoomEndedAt < MIN_GAP_MS) {
      return false;
    }
    this.lastRoomEndedAt = this.now();
    return this.channel.post(BOARD, "room-ended", { id: this.core.nextId("e") });
  }

  /** The page's last tell as the game sees it: plain data, `{ leaderboard, room, signedIn }`, or null before one. */
  contextView() {
    if (!this.caps) {
      return null;
    }
    const page = this.caps.leaderboard;
    return {
      leaderboard: page
        ? {
            v: page.v,
            submit: page.submit,
            features: [...page.features],
            boards: plain([...page.boards.values()]),
          }
        : null,
      room: this.caps.room ? { ...this.caps.room } : null,
      signedIn: this.caps.signedIn,
    };
  }

  /** @param {any} data a message from the page, its window and origin checked (channel.js) */
  hear(data) {
    this.keep(this.state.heard, data);
    this.state.origin = this.channel.origin;
    if (data.type === CAPS) {
      this.hearCaps(data);
    } else {
      this.hearBoard(data);
    }
  }

  /** @param {any} data */
  hearCaps(data) {
    const next = readCaps(data);
    if (!next) {
      return;
    }
    // who plays changed: the rows kept as theirs are no longer
    if (this.caps && this.caps.signedIn !== next.signedIn) {
      this.snapshots.forget();
    }
    this.caps = next;
    this.state.context = this.contextView();
    for (const run of this.waiting) {
      run.decide();
    }
    for (const run of [...this.waiting]) {
      if (run.mode !== "waiting") {
        this.waiting.delete(run);
      }
    }
    this.summarize();
    if (this.roomEndedLater) {
      this.roomEndedLater = false;
      this.sendRoomEnded();
    }
    const view = this.contextView();
    for (const listener of this.contextListeners) {
      this.call(listener, plain(view), "a site.onContext callback");
    }
  }

  retire() {
    if (this.retired) {
      return;
    }
    this.retired = true;
    this.channel.close();
    if (this.deadline !== null) {
      this.timers.clearTimeout(this.deadline);
    }
    for (const run of this.waiting) {
      run.decide();
    }
    this.waiting.clear();
    for (const { resolve, timer } of this.queries.values()) {
      this.timers.clearTimeout(timer);
      resolve({ ok: false, reason: "unavailable" });
    }
    this.queries.clear();
  }
}

/**
 * What a game holds of its site.
 * @param {Site} site
 */
function siteApi(site) {
  return {
    version: SDK_VERSION,
    sdk: SDK_ID,
    /** Whether a page embeds the game. */
    get framed() {
      return site.channel.framed;
    },
    /** What the page last told: `{ leaderboard, room, signedIn }`, or null before it did. */
    get context() {
      return site.contextView();
    },
    /**
     * Calls `callback(context)` with everything the page tells (at once with the last, if any).
     * Returns off().
     * @param {(context: any) => void} callback
     */
    onContext(callback) {
      if (typeof callback !== "function") {
        throw new TypeError("site.onContext takes a function, (context) => …");
      }
      site.contextListeners.add(callback);
      if (site.caps) {
        site.call(callback, plain(site.contextView()), "a site.onContext callback");
      }
      return () => site.contextListeners.delete(callback);
    },
    /** A board of the game's declaration, by its key: the same one each call. @param {string} key */
    leaderboard: (key) => site.boardOf(key),
    /**
     * In a room's copy: asks the page for this match's results, which reach `board.onResult`; before
     * the page's first tell the ask waits for it. False when it will not go.
     */
    roomEnded: () => site.roomEnded(),
    state: site.state,
  };
}

/**
 * A site: `win` is the game's window, `now` a clock in ms, `timers` `{ setTimeout, clearTimeout }`
 * (tests pass their own), `declaration` the game's own meshy-game.json, which says how its boards rank where no
 * page lists them. Returns `{ api, retire, state, version }`.
 * @param {{ win?: any, now?: () => number, timers?: typeof browserTimers, expose?: boolean, declaration?: unknown }} [options]
 */
export function createSite({
  win = globalThis.window,
  now = () => globalThis.performance?.now() ?? Date.now(),
  timers = browserTimers,
  expose = true,
  declaration,
} = {}) {
  const site = new Site({ win, now, timers, declaration });
  const api = siteApi(site);
  if (expose) {
    /** @type {any} */ (globalThis).__meshyLeaderboards = site.state;
  }
  site.channel.open({ type: CAPS, v: PROTOCOL, op: "ask", sdk: SDK_ID });
  return { api, retire: () => site.retire(), state: site.state, version: SDK_VERSION };
}
