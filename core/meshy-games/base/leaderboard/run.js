// A run (README.md, "Leaderboards"): one ticket from the page, what the page read for it as it
// started (the prefetch), its checkpoints and its score. Gameplay never waits on it: `start`
// returns a run at once, `ready` settles within READY_MS, `checkpoint` is never awaited, and `end`
// always settles (SCORE_TIMEOUT_MS at the latest). Each board's dims are given with its entry at
// the end; the dims a run starts with only say which sub-board to prefetch.
import { BOARD } from "./channel.js";
import {
  boardDims,
  isReason,
  readDims,
  readOutcomes,
  readPrefetch,
  readRefused,
  wireResults,
} from "./values.js";

/** `run.ready` settles to null when the page has not answered the run within this long. */
export const READY_MS = 2000;
/** A run started before the page told what it offers waits for that until this long after meshySite(). */
export const CONTEXT_WAIT_MS = 2000;
/** `run.end` settles to `timeout` when no `scored` came within this long; ending it again with the same results resends. */
export const SCORE_TIMEOUT_MS = 20_000;
/** Checkpoints of one run go at most this often; the page forwards at most one per board's checkpointSeconds. */
export const CHECKPOINT_GAP_MS = 1000;

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * A stable text for a run's results, to tell the same results from others when a run is ended
 * again.
 * @param {any} value
 * @returns {string}
 */
function sameness(value) {
  if (Array.isArray(value)) {
    return `[${value.map(sameness).join(",")}]`;
  }
  if (isObject(value)) {
    return `{${Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${sameness(value[key])}`)
      .join(",")}}`;
  }
  return typeof value === "number" && !Number.isFinite(value)
    ? String(value)
    : JSON.stringify(value);
}

/**
 * A `started` from the page, read: `{ ok, reason?, expiresAt?, prefetch? }`, or null.
 * @param {any} data
 */
export function readStarted(data) {
  if (typeof data.ok !== "boolean") {
    return null;
  }
  /** @type {{ ok: boolean, reason?: string, expiresAt?: string | number, prefetch?: unknown }} */
  const out = { ok: data.ok };
  if (isReason(data.reason)) {
    out.reason = data.reason;
  }
  if (typeof data.expiresAt === "string" || Number.isFinite(data.expiresAt)) {
    out.expiresAt = data.expiresAt;
  }
  if (data.prefetch !== undefined) {
    out.prefetch = data.prefetch;
  }
  return out;
}

/**
 * A `scored` from the page, read: `{ ok: true, late, boards, refused }` or `{ ok: false, late,
 * reason, refused }`, or null.
 * @param {any} data
 */
export function readScored(data) {
  if (typeof data.ok !== "boolean") {
    return null;
  }
  const late = data.late === true;
  const refused = readRefused(data.refused);
  if (!data.ok) {
    return isReason(data.reason) ? { ok: false, late, reason: data.reason, refused } : null;
  }
  const boards = readOutcomes(data.boards);
  return boards ? { ok: true, late, boards, refused } : null;
}

/**
 * What a game holds of a run. `await board.start()` gives the run too: awaiting resolves to a twin
 * of it that is not itself awaitable.
 * @param {Run} run
 */
function runApi(run) {
  /** @type {Record<string, any>} */
  const api = {
    /** The run's id while the page takes it; null for a run that is inert (no page, a room, a board not offered). */
    get id() {
      return run.mode === "live" ? run.reserved : null;
    },
    /** The board it was started on, whose prefetch `ready` gives. */
    get board() {
      return run.primary;
    },
    /** The dims the prefetch is read for. */
    get dims() {
      return { ...run.dims };
    },
    /** What the page said of the run's ticket (`started`), or null before it did. */
    get ticket() {
      return run.ticket ? { ...run.ticket } : null;
    },
    /** Why the run is inert, or null while it may still count. */
    get reason() {
      return run.mode === "inert" ? run.reason : null;
    },
    get ended() {
      return run.ending !== null;
    },
    /** The prefetch the page read as the run started (protocol.md), or null: never waits more than READY_MS. */
    ready: run.ready,
    /** @param {Record<string, unknown>} values */
    checkpoint: (values) => run.checkpoint(values),
    /** @param {Record<string, unknown>} results */
    end: (results) => run.end(results),
  };
  const twin = Object.defineProperties({}, Object.getOwnPropertyDescriptors(api));
  api.then = (/** @type {any} */ onFulfilled, /** @type {any} */ onRejected) =>
    Promise.resolve(twin).then(onFulfilled, onRejected);
  return api;
}

/**
 * A run for the site `core` (site.js), started on the board `primary` with `dims` for its
 * prefetch. The core decides what the run is with `decide()`: now, and again when the page first
 * tells what it offers (or CONTEXT_WAIT_MS pass without that).
 */
export class Run {
  /**
   * @param {any} core
   * @param {{ primary?: string, dims?: unknown }} [options]
   */
  constructor(core, { primary, dims } = {}) {
    this.core = core;
    this.primary = primary;
    this.reserved = /** @type {string} */ (core.nextRunId());
    this.startedAt = /** @type {number} */ (core.now());
    /** the dims the prefetch is read for: the primary board's own, when every one is a value it declares */
    this.dims = readDims(dims) ?? {};
    /** @type {"waiting" | "live" | "inert"} */
    this.mode = "waiting";
    /** @type {string | null} */
    this.reason = null;
    /** @type {{ ok: boolean, reason?: string, expiresAt?: string | number } | null} */
    this.ticket = null;
    /** @type {number | null} */
    this.sentAt = null;
    /** @type {any} */
    this.sendTimer = null;
    /** @type {any} */
    this.readyTimer = null;
    this.readySettled = false;
    /** @type {(value: any) => void} */
    this.resolveReady = () => {};
    /** @type {Promise<any>} */
    this.ready = new Promise((resolve) => (this.resolveReady = resolve));
    /** @type {(went: boolean) => void} */
    this.resolveSent = () => {};
    /** @type {Promise<boolean>} */
    this.sent = new Promise((resolve) => (this.resolveSent = resolve));
    /** @type {() => void} */
    this.resolveDecided = () => {};
    /** @type {Promise<void>} */
    this.decided = new Promise((resolve) => (this.resolveDecided = resolve));
    /**
     * the first end(): its results' sameness, the promise end() returned, whether the score went,
     * what went (`wire`) and what the SDK refused itself (`local`), the answer's resolve and
     * timer, and the result once there is one
     * @type {any}
     */
    this.ending = null;
    /** @type {{ latest: Record<string, unknown> | null, timer: any, lastAt: number, waiting: boolean }} */
    this.checkpoints = { latest: null, timer: null, lastAt: -Infinity, waiting: false };
    this.api = runApi(this);
  }

  get ended() {
    return this.ending !== null;
  }

  /** @param {any} value */
  settleReady(value) {
    if (this.readySettled) {
      return;
    }
    this.readySettled = true;
    if (this.readyTimer) {
      this.core.timers.clearTimeout(this.readyTimer);
    }
    this.readyTimer = null;
    this.resolveReady(value);
  }

  /** @param {string} why */
  inert(why) {
    if (this.mode === "inert") {
      return;
    }
    this.mode = "inert";
    this.reason = why;
    if (this.sendTimer) {
      this.core.timers.clearTimeout(this.sendTimer);
    }
    this.sendTimer = null;
    this.settleReady(null);
    this.resolveSent(false);
    this.resolveDecided();
    this.core.changed();
  }

  decide() {
    if (this.mode !== "waiting") {
      return;
    }
    const verdict = this.core.verdict(this.primary);
    if (verdict.wait) {
      return;
    }
    if (verdict.inert) {
      this.inert(verdict.inert);
      return;
    }
    this.mode = "live";
    const board = this.core.leaderboard()?.boards.get(this.primary);
    const steer = board ? boardDims(board.dims, this.dims) : null;
    this.dims = steer && steer.unknown.length === 0 ? steer.own : {};
    this.resolveDecided();
    const delay = this.core.runSlot() - this.core.now();
    if (delay <= 0) {
      this.send();
    } else {
      this.sendTimer = this.core.timers.setTimeout(() => this.send(), delay);
    }
    this.core.changed();
  }

  send() {
    this.sendTimer = null;
    if (this.mode !== "live") {
      return;
    }
    const dims = Object.keys(this.dims).length > 0 ? { dims: { ...this.dims } } : {};
    if (
      !this.core.channel.post(BOARD, "run", { id: this.reserved, board: this.primary, ...dims })
    ) {
      this.inert("unavailable");
      return;
    }
    this.sentAt = this.core.now();
    this.resolveSent(true);
    this.readyTimer = this.core.timers.setTimeout(() => this.settleReady(null), READY_MS);
  }

  /** @param {any} data */
  onStarted(data) {
    const started = readStarted(data);
    if (!started || this.mode !== "live") {
      return;
    }
    this.ticket = {
      ok: started.ok,
      ...(started.reason ? { reason: started.reason } : {}),
      ...(started.expiresAt !== undefined ? { expiresAt: started.expiresAt } : {}),
    };
    // a run the page could not take (limited, error, room, …) has no ticket: it ends with that
    // reason, without a score
    if (!started.ok) {
      this.inert(started.reason ?? "unavailable");
      return;
    }
    const prefetch = this.core.has("prefetch") ? readPrefetch(started.prefetch) : null;
    this.core.snapshots.prefetched(prefetch);
    this.settleReady(prefetch);
    this.core.changed();
  }

  /**
   * The page's answer to this run's score, or one that came after end() gave up waiting.
   * @param {any} data
   */
  onScored(data) {
    const answer = readScored(data);
    if (!answer || !this.ending?.posted) {
      return;
    }
    if (!answer.late && this.ending.resolve) {
      this.core.timers.clearTimeout(this.ending.timer);
      const resolve = this.ending.resolve;
      this.ending.resolve = null;
      this.ending.timer = null;
      resolve(this.merged(answer));
      return;
    }
    // a late answer (the visitor signed in), or one slower than SCORE_TIMEOUT_MS: the boards'
    // onResult hear it
    this.core.deliver(Object.keys(this.ending.wire), answer, this.reserved);
  }

  /** @param {any} answer */
  merged(answer) {
    const refused = { ...this.ending.local, ...answer.refused };
    if (answer.ok) {
      return { ok: true, late: false, boards: answer.boards, refused };
    }
    return {
      ok: false,
      reason: answer.reason,
      late: false,
      ...(Object.keys(refused).length > 0 ? { refused } : {}),
    };
  }

  /** @param {any} result */
  done(result) {
    this.ending.result = result;
    this.core.answered(this, result);
    this.core.changed();
    return result;
  }

  post() {
    // a page that can no longer be reached (a retired copy of the SDK) answers nothing
    if (!this.core.channel.post(BOARD, "score", { id: this.reserved, results: this.ending.wire })) {
      return Promise.resolve(this.done({ ok: false, reason: "unavailable", late: false }));
    }
    this.ending.posted = true;
    this.ending.result = null;
    return new Promise((resolve) => {
      this.ending.resolve = resolve;
      this.ending.timer = this.core.timers.setTimeout(() => {
        this.ending.resolve = null;
        this.ending.timer = null;
        resolve({ ok: false, reason: "timeout", late: false });
      }, SCORE_TIMEOUT_MS);
    }).then((result) => this.done(result));
  }

  /** @param {Record<string, unknown>} results */
  async hand(results) {
    // ended before the page's first tell let the run ask for its ticket: a ticket asked for now
    // would be younger than the run, so the run is not counted, and asks for none
    if (this.mode === "waiting") {
      this.inert("no-run");
    }
    if (this.mode === "inert") {
      return this.done({ ok: false, reason: this.reason, late: false });
    }
    const leaderboard = this.core.leaderboard();
    if (!leaderboard || leaderboard.submit !== "on") {
      const reason = leaderboard?.submit === "room" ? "room" : "unavailable";
      return this.done({ ok: false, reason, late: false });
    }
    // a page run never counts on a board that takes verified (room) scores only
    const boards = new Map([...leaderboard.boards].filter(([, board]) => !board.verifiedOnly));
    const wire = wireResults(results, boards, { keys: leaderboard.features.includes("keys") });
    if (!wire) {
      return this.done({ ok: false, reason: "invalid", late: false });
    }
    if (Object.keys(wire.results).length === 0) {
      const reasons = Object.values(wire.refused);
      return this.done({
        ok: false,
        reason: reasons.includes("invalid") ? "invalid" : "unavailable",
        late: false,
        ...(reasons.length > 0 ? { refused: wire.refused } : {}),
      });
    }
    await this.sent;
    if (this.mode !== "live") {
      return this.done({ ok: false, reason: this.reason ?? "unavailable", late: false });
    }
    this.ending.wire = wire.results;
    this.ending.local = wire.refused;
    return this.post();
  }

  /**
   * Hands the run in: each board's entry, a number or `{ value | keys, dims?, meta? }`. Resolves
   * to `{ ok: true, late: false, boards, refused }` or `{ ok: false, reason, refused? }`; never
   * rejects.
   * @param {Record<string, unknown>} results
   * @returns {Promise<any>}
   */
  end(results) {
    const same = sameness(results);
    if (this.ending) {
      if (this.ending.same === same) {
        // the same results again: the answer in flight or given; after a timeout, the score again
        // (the page answers a score it has seen with the same scored)
        if (this.ending.posted && this.ending.result?.reason === "timeout") {
          this.ending.promise = this.post();
        }
        return this.ending.promise;
      }
      if (this.ending.posted) {
        return Promise.resolve({ ok: false, reason: "duplicate", late: false });
      }
      if (!this.ending.result) {
        return this.ending.promise.then(() => this.end(results));
      }
    }
    this.dropCheckpoints();
    this.ending = {
      same,
      posted: false,
      result: null,
      wire: null,
      local: {},
      resolve: null,
      timer: null,
    };
    this.core.ended(this, results);
    this.ending.promise = this.hand(results);
    return this.ending.promise;
  }

  dropCheckpoints() {
    if (this.checkpoints.timer) {
      this.core.timers.clearTimeout(this.checkpoints.timer);
    }
    this.checkpoints.timer = null;
    this.checkpoints.latest = null;
  }

  flushCheckpoint() {
    this.checkpoints.timer = null;
    if (!this.checkpoints.latest || this.ending || this.mode !== "live") {
      return;
    }
    const results = this.checkpoints.latest;
    this.core.channel.post(BOARD, "checkpoint", { id: this.reserved, results });
    this.checkpoints.latest = null;
    this.checkpoints.lastAt = this.core.now();
  }

  scheduleCheckpoint() {
    if (this.checkpoints.timer || this.checkpoints.waiting) {
      return;
    }
    if (this.sentAt === null) {
      this.checkpoints.waiting = true;
      void this.sent.then((went) => {
        this.checkpoints.waiting = false;
        if (went) {
          this.scheduleCheckpoint();
        }
      });
      return;
    }
    const wait = this.checkpoints.lastAt + CHECKPOINT_GAP_MS - this.core.now();
    if (wait <= 0) {
      this.flushCheckpoint();
    } else {
      this.checkpoints.timer = this.core.timers.setTimeout(() => this.flushCheckpoint(), wait);
    }
  }

  /**
   * Progress so far, on progress boards only (others are left out), each entry as at the end:
   * each board's newest goes to the page at most once a second, and none after end(). False when
   * nothing could go (not a live run, no `checkpoint` feature, nothing valid on a progress board).
   * @param {Record<string, unknown>} values
   */
  checkpoint(values) {
    if (this.mode !== "live" || this.ending) {
      return false;
    }
    const leaderboard = this.core.leaderboard();
    if (
      !leaderboard ||
      leaderboard.submit !== "on" ||
      !leaderboard.features.includes("checkpoint")
    ) {
      return false;
    }
    const progress = new Map(
      [...leaderboard.boards].filter(
        ([, board]) => board.run === "progress" && !board.verifiedOnly,
      ),
    );
    const wire = wireResults(values, progress, { keys: leaderboard.features.includes("keys") });
    if (!wire || Object.keys(wire.results).length === 0) {
      return false;
    }
    // each board's newest: a checkpoint of one board keeps what is still pending of the others
    this.checkpoints.latest = { ...this.checkpoints.latest, ...wire.results };
    this.scheduleCheckpoint();
    return true;
  }

  /** Whether nothing more will come for this run: inert, or ended with an answer no later one follows (not sign-in, not timeout). */
  settled() {
    if (this.mode === "inert") {
      return true;
    }
    const result = this.ending?.result;
    return Boolean(
      result && !this.ending.resolve && result.reason !== "sign-in" && result.reason !== "timeout",
    );
  }

  /** For the site's state, for checks. */
  summary() {
    return {
      id: this.reserved,
      board: this.primary,
      dims: { ...this.dims },
      mode: this.mode,
      reason: this.reason,
      ticket: this.ticket,
      sentAt: this.sentAt,
      result: this.ending?.result ?? null,
    };
  }
}

/**
 * A run for the site `core`, started on the board `primary` with `dims` for its prefetch.
 * @param {any} core
 * @param {{ primary?: string, dims?: unknown }} [options]
 */
export function createRun(core, options) {
  return new Run(core, options);
}
