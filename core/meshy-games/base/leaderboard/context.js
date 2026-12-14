// What the page tells of leaderboards, read from its `meshy-games:caps` tell (protocol.md, "What the page offers"):
// whether it takes this game's runs, what it does beyond them, and the live boards as meshyd registered them. A page
// that does not answer the ask offers nothing: the game plays on, without leaderboards.
import { CAPS, PROTOCOL } from "./channel.js";
import { BETTER, BOARD_KEY, DIM_VALUE, NAME, PERIODS } from "./values.js";

/** The leaderboard capability's version this SDK speaks: a page offering another is taken as offering none. */
export const LEADERBOARD_V = 1;
/** What a page's leaderboard may do beyond runs and scores (`capabilities.leaderboard.features`). */
export const FEATURES = [
  "prefetch",
  "checkpoint",
  "keys",
  "neighbours",
  "query",
  "players",
  "room-results",
  "list",
];
export const SUBMIT = ["on", "room", "off"];

const isObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const strings = (list) => Array.isArray(list) && list.every((item) => typeof item === "string");

/**
 * A `tell` from the page, read, or null when it is not one: `{ leaderboard, room, signedIn }`.
 * - `leaderboard`: the leaderboard capability read, `{ v, submit, features, boards }` (boards by key), or null. Whatever
 *   else the page lists is not this package's, and is left unread.
 * - `room`: `{ id }` when this frame is a room's copy, else null. `signedIn`: whether the visitor is.
 */
export function readCaps(data) {
  if (!isObject(data) || data.type !== CAPS || data.v !== PROTOCOL || data.op !== "tell") {
    return null;
  }
  if (!isObject(data.capabilities)) {
    return null;
  }
  const room =
    isObject(data.room) &&
    typeof data.room.id === "string" &&
    data.room.id.length > 0 &&
    data.room.id.length <= 100
      ? { id: data.room.id }
      : null;
  return {
    leaderboard: readLeaderboard(data.capabilities.leaderboard),
    room,
    signedIn: data.signedIn === true,
  };
}

/** The leaderboard capability, read: null when absent or of a version this SDK does not speak. */
export function readLeaderboard(value) {
  if (!isObject(value) || value.v !== LEADERBOARD_V) {
    return null;
  }
  const submit = SUBMIT.includes(value.submit) ? value.submit : "off";
  const features = strings(value.features)
    ? FEATURES.filter((f) => value.features.includes(f))
    : [];
  const boards = new Map();
  if (Array.isArray(value.boards)) {
    for (const entry of value.boards) {
      const board = readBoardInfo(entry);
      if (board && !boards.has(board.key)) {
        boards.set(board.key, board);
      }
    }
  }
  return { v: LEADERBOARD_V, submit, features, boards };
}

/**
 * A board as the page lists it (`capabilities.leaderboard.boards[]`), or null when its key or sort keys are
 * unusable: `{ key, title, run, aggregate, sort, dims, columns, periods, verifiedOnly }`. A run kind, an aggregate or
 * a column type newer than this SDK is kept as sent; a dims or columns entry it cannot read is left out.
 */
export function readBoardInfo(entry) {
  if (!isObject(entry) || typeof entry.key !== "string" || !BOARD_KEY.test(entry.key)) {
    return null;
  }
  if (!Array.isArray(entry.sort) || entry.sort.length < 1) {
    return null;
  }
  const sort = [];
  for (const key of entry.sort) {
    if (
      !isObject(key) ||
      typeof key.name !== "string" ||
      !NAME.test(key.name) ||
      !BETTER.includes(key.better)
    ) {
      return null;
    }
    sort.push({
      name: key.name,
      better: key.better,
      ...(typeof key.unit === "string" ? { unit: key.unit } : {}),
    });
  }
  const dims = {};
  if (isObject(entry.dims)) {
    for (const [name, values] of Object.entries(entry.dims)) {
      if (NAME.test(name) && strings(values) && values.every((v) => DIM_VALUE.test(v))) {
        dims[name] = [...values];
      }
    }
  }
  const columns = {};
  if (isObject(entry.columns)) {
    for (const [name, type] of Object.entries(entry.columns)) {
      if (NAME.test(name) && typeof type === "string") {
        columns[name] = type;
      }
    }
  }
  const short = (value, fallback) =>
    typeof value === "string" && value.length > 0 && value.length <= 32 ? value : fallback;
  return {
    key: entry.key,
    title: typeof entry.title === "string" ? entry.title : entry.key,
    run: short(entry.run, "single"),
    aggregate: short(entry.aggregate, "best"),
    sort,
    dims,
    columns,
    periods: strings(entry.periods)
      ? PERIODS.filter((p) => p === "all" || entry.periods.includes(p))
      : ["all"],
    verifiedOnly: entry.verifiedOnly === true,
  };
}
