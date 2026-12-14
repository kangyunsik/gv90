// Leaderboards for a game with rules, for several players: the multiplayer kit and a game's leaderboards, wired in
// the game. A file of its own, which only such a game imports: nothing else of the leaderboards imports it, and it
// imports nothing (it is handed the site and the kit's session). Neither imports the
// other: the kit runs the rules and ends a match with `api.end({ …, boards })`, keyed by board and
// then by `player.uid ?? player.id`; these helpers hand the local player's part of that to a run
// when the rules ran in this page, and ask the page for a room's results when they ran on a room's
// server, which the platform records.

/** @param {unknown} v @returns {v is Record<string, any>} */
const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

/**
 * One player's part of a match result's `boards`: `{ [board]: entry }`, other seats left out, where `boards` is keyed
 * by board, then by `player.uid ?? player.id`. `self` is that key for the player whose run this is, or a list of keys
 * to try in order (`[uid, id]`). `dims`, when given, is added to each entry that names none, so the entry carries the
 * dims of the sub-board it goes on (a board ignores dims it does not declare). A board without an entry for `self`
 * is left out.
 * @param {unknown} boards
 * @param {string | (string | null | undefined)[] | null | undefined} self
 * @param {{ dims?: Record<string, string> | null }} [options]
 */
export function kitScores(boards, self, { dims = null } = {}) {
  /** @type {Record<string, unknown>} */
  const out = {};
  if (!isObject(boards)) {
    return out;
  }
  const keys = (Array.isArray(self) ? self : [self]).filter(
    /** @returns {key is string} */ (key) => typeof key === "string" && key.length > 0,
  );
  for (const [board, seats] of Object.entries(boards)) {
    if (!isObject(seats)) {
      continue;
    }
    const key = keys.find(
      (k) => Object.hasOwn(seats, k) && seats[k] !== undefined && seats[k] !== null,
    );
    if (key === undefined) {
      continue;
    }
    const entry = seats[key];
    if (!isObject(dims) || Object.keys(dims).length === 0) {
      out[board] = entry;
    } else if (typeof entry === "number") {
      out[board] = { value: entry, dims: { ...dims } };
    } else if (isObject(entry) && entry.dims === undefined) {
      out[board] = { ...entry, dims: { ...dims } };
    } else {
      out[board] = entry;
    }
  }
  return out;
}

/**
 * Follows a kit session (the `session` startSession gives the view) with no change to the kit. When a match starts in
 * this page (`session.mode` "local"), a run starts on `board` (when none is named, the first board the page lists that
 * takes page runs, not only verified ones),
 * with `dims(settings)` for its prefetch; when it ends, the local player's entries of `session.lobby.result.boards`
 * are handed to `run.end`, each carrying `dims(settings)` unless the rules gave it its own, and `onEnd(result)` hears
 * what came of it. A run asks for its ticket as its match starts, and a match that starts before the page lists a
 * board gets its run once a tell lists one; one that also ends before then had no ticket, so it is not counted:
 * `onEnd` hears `no-run` (the page had not told yet) or `unavailable` (it lists no board), and nothing is handed in.
 * In a room (`"online"`) the room's server records the match: when it ends, the page is asked for its results
 * (`site.roomEnded()`, which waits for the page's first tell), and they reach each board's `onResult`. Returns
 * `{ run, update(), stop() }`; `update()` checks the phase now (it is also checked on every lobby change).
 * @param {any} site what meshySite() gives
 * @param {any} session the kit's session
 * @param {{ board?: string | null, dims?: (settings: Record<string, unknown>) => Record<string, string>, onEnd?: (result: any) => void }} [options]
 */
export function kitSession(
  site,
  session,
  { board = null, dims = () => ({}), onEnd = () => {} } = {},
) {
  if (!session || typeof session.on !== "function") {
    throw new TypeError("kitSession takes the kit's session, what startSession gives the view");
  }
  /** @type {string | null} */
  let phase = null;
  /** @type {any} */
  let run = null;
  /**
   * a match in play with no board to start a run on (the page has not told, or told none yet): its
   * run starts once a tell lists one
   */
  let waiting = false;
  let stopped = false;
  const self = () => [session.me?.uid, session.id].filter((key) => typeof key === "string");
  const settings = () => session.lobby?.settings ?? {};
  // a run in this page never counts on a board that takes room scores only: start it on one that takes it
  const boardKey = () =>
    board ??
    site.context?.leaderboard?.boards?.find((/** @type {any} */ entry) => !entry.verifiedOnly)
      ?.key ??
    null;

  /** @param {any} result what came of a match */
  function report(result) {
    try {
      onEnd(result);
    } catch (error) {
      console.error("[meshy-game-sdk] kitSession's onEnd threw", error);
    }
  }

  function start() {
    const key = boardKey();
    waiting = key === null;
    run = key ? site.leaderboard(key).start({ dims: dims(settings()) }) : null;
  }

  function ended() {
    if (run) {
      const ending = run;
      run = null;
      const results = kitScores(session.lobby?.result?.boards, self(), { dims: dims(settings()) });
      void ending.end(results).then(report);
    } else if (waiting) {
      // the match ran without a ticket: a score handed in on one asked for now would be refused
      const reason = site.context === null ? "no-run" : "unavailable";
      void Promise.resolve({ ok: false, reason, late: false }).then(report);
    }
  }

  function update() {
    if (stopped) {
      return;
    }
    const next = session.phase;
    if (next === phase) {
      return;
    }
    phase = next;
    if (session.mode === "local" && next === "playing") {
      start();
      return;
    }
    if (session.mode === "local" && next === "ended") {
      ended();
    } else if (session.mode === "online" && next === "ended") {
      site.roomEnded();
    }
    waiting = false;
  }

  /** A tell: the run of a match in play that started before the page listed a board. */
  function told() {
    if (!stopped && waiting && session.phase === "playing" && session.mode === "local") {
      start();
    }
  }

  const off = session.on("lobby", update);
  const offContext = site.onContext(told);
  update();
  return {
    get run() {
      return run;
    },
    update,
    stop() {
      stopped = true;
      if (typeof off === "function") {
        off();
      }
      offContext();
    },
  };
}
