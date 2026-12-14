// A game's leaderboards on the page that frames it, the game's side of the messages (protocol.md): their names, whom
// the game hears, the window it posts to, and the paces they keep. Every message is
// `{ type: "meshy-games:<name>", v: 1, op, ... }`: the handshake (`caps`) and the leaderboards' own (`board`).

/** The version every message carries as `v`; either side ignores another. */
export const PROTOCOL = 1;

/** The handshake: op "ask" (game → page: what do you offer?), "tell" (page → game: capabilities, room, signedIn). */
export const CAPS = "meshy-games:caps";
export const CAPS_OPS = { game: ["ask"], page: ["tell"] };
/** Leaderboards: runs, scores, reads, a room's results. */
export const BOARD = "meshy-games:board";
export const BOARD_OPS = {
  game: ["run", "checkpoint", "score", "query", "list", "room-ended"],
  page: ["started", "scored", "queried", "listed", "room-scored"],
};
/** The ops a page sends, by type: what the game hears. */
const HEARD = { [CAPS]: CAPS_OPS.page, [BOARD]: BOARD_OPS.page };

/** Every message but `caps` names itself with an id of 1 to ID_MAX characters. */
export const ID_MAX = 100;
/**
 * The game's own gap: one run a second, one query a second for each board and one list for each board's view. The
 * page drops a run that comes less than PAGE_GAP_MS after the last it took: delivery jitter brings two sent a second
 * apart closer than that.
 */
export const MIN_GAP_MS = 1000;
export const PAGE_GAP_MS = 700;

/**
 * Where a post to the page at `origin` is addressed: the origin itself where it is a site's (http or https), else
 * "*". A page in a sandbox ("null") and a client's own window (a file, an app's scheme) have no origin a target can
 * name; the post still reaches only `window.parent`, the one window the game hears.
 * @param {string} origin
 */
export const targetOf = (origin) => (/^https?:\/\//.test(origin) ? origin : "*");

/** A message id as the page takes it: a string of 1 to ID_MAX characters. */
export const isId = (id) => typeof id === "string" && id.length > 0 && id.length <= ID_MAX;

/** Whether `data` is a message from the page this package hears: its type, `v: 1`, and an op the page sends. */
export const fromPage = (data) =>
  Boolean(
    data &&
    typeof data === "object" &&
    Object.hasOwn(HEARD, data.type) &&
    data.v === PROTOCOL &&
    HEARD[data.type].includes(data.op),
  );

/**
 * One page, as the game hears and talks to it. `win` is the game's window (tests pass their own). Messages count only
 * from `win.parent`, of the handshake's type or the leaderboards', with `v: 1` and a page's op. Whichever page frames the game is its page: a
 * Meshy site, the platform's frame page, a client's window. Its first `tell` pins its origin, and from then on only
 * that origin is heard and posted to (targetOf). `ask` goes to "*": it says only that the
 * game listens. `onMessage(data)` gets each message heard after the checks.
 */
export class Channel {
  /**
   * the page's origin, from its first tell: null until then, and nothing but ask is posted meanwhile
   * @type {string | null}
   */
  origin = null;
  /** closed by a newer copy of the SDK: nothing more is heard or posted, queued sends included */
  closed = false;

  /**
   * @param {{ win: any, now: () => number, onMessage: (data: any) => void, onSay?: (data: any) => void }} options
   */
  constructor({ win, now, onMessage, onSay = () => {} }) {
    this.win = win;
    this.now = now;
    this.onMessage = onMessage;
    this.onSay = onSay;
    this.framed = Boolean(win && win.parent && win.parent !== win);
  }

  /** Starts listening and asks the page what it offers, once. Nothing happens outside a frame. */
  open(ask) {
    if (!this.framed || this.opened || this.closed) {
      return;
    }
    this.opened = true;
    this.win.addEventListener("message", this.hear);
    this.win.parent.postMessage(ask, "*");
    this.onSay(ask);
  }

  hear = (e) => {
    if (e.source !== this.win.parent || !fromPage(e.data)) {
      return;
    }
    if (this.origin === null) {
      // the page's first word is its tell, and whoever says it from the parent's window is the page
      if (e.data.type !== CAPS || typeof e.origin !== "string") {
        return;
      }
      this.origin = e.origin;
    } else if (e.origin !== this.origin) {
      return;
    }
    this.onMessage(e.data);
  };

  /** Posts `{ type, v: 1, op, ...fields }` to the page, once it has answered; false before, and once closed. */
  post(type, op, fields = {}) {
    if (!this.framed || this.origin === null || this.closed) {
      return false;
    }
    const message = { type, v: PROTOCOL, op, ...fields };
    this.win.parent.postMessage(message, targetOf(this.origin));
    this.onSay(message);
    return true;
  }

  /** Stops for good: a newer copy of the SDK took over, and this one's queued sends go nowhere. */
  close() {
    if (this.opened) {
      this.win.removeEventListener?.("message", this.hear);
    }
    this.opened = false;
    this.closed = true;
  }
}
