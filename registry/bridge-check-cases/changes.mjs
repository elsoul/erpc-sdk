// Makes a check case out of a base and what changes in it. The fixture keeps every change as a
// replacement of text, so that a case can hold broken JSON, exact numbers and very long values.

import { BASES } from "./bases.mjs";

/** A value that takes the key away. */
export const MISSING = Symbol("missing");

/** A number exactly as it stands in the JSON, such as `1e2`. */
export const lexeme = (text) => `<number ${text}>`;
const LEXEME = /"<number ([^"]*)>"/gu;
/** Correct JSON, but no binary64 number can hold it. */
export const TOO_LARGE = lexeme("1e999");

/** `text`, `times` times. The fixture holds it once, and its readers repeat it. */
export const repeated = (text, times) => `<${times} times ${text}>`;
const REPEATED = /<(\d+) times ([^>]*)>/u;

/** A value with words for the ID of its case, in place of the value itself. */
export const named = (words, value) => ({ [NAME]: words, value });
const NAME = Symbol("name");
const isNamed = (value) => value !== null && typeof value === "object" && NAME in value;

/** For a value that the languages with types cannot write: another type, or no value at all. */
export const UNTYPED = { untyped: true };

// No byte of the fixture is invisible.
const json = (value) => JSON.stringify(value).replace(LEXEME, "$1").replaceAll("\u007f", "\\u007f");

/** The document `text` as a value, for a change that is made of what is there. */
export const documentOf = (baseId, name) => JSON.parse(BASES[baseId].texts[name]);

/** `value` with `other` at a place such as `quotes.0.quoteId`. */
export const withValue = (value, place, other) => {
  const [key, ...rest] = place.split(".");
  const next = Array.isArray(value) ? [...value] : { ...value };
  if (rest.length > 0) next[key] = withValue(next[key], rest.join("."), other);
  else if (other !== MISSING) next[key] = other;
  else if (Array.isArray(next)) next.splice(Number(key), 1);
  else delete next[key];
  return next;
};

/** The shortest part of `before` that is there once and that makes `after` when it is replaced. */
const difference = (before, after) => {
  let start = 0;
  let end = 0;
  const shorter = Math.min(before.length, after.length);
  while (start < shorter && before[start] === after[start]) start += 1;
  while (end < shorter - start && before.at(-1 - end) === after.at(-1 - end)) end += 1;
  const part = () => before.slice(start, before.length - end);
  while (part() === "" || before.split(part()).length !== 2) {
    if (start > 0) start -= 1;
    else end -= 1;
  }
  return { from: part(), to: after.slice(start, after.length - end) };
};

/** What to replace, one after the other, to get from the document of the base to the changed one. */
const replacements = (baseId, name, change) => {
  let text = BASES[baseId].texts[name];
  const found = [];
  const replace = (after) => {
    if (after === text) throw new Error(`${baseId}: nothing changes in ${name}`);
    found.push({ text: name, ...difference(text, after) });
    text = after;
    for (let match; (match = REPEATED.exec(text)) !== null;) {
      const [from, times, to] = match;
      found.push({ text: name, from, to, times: Number(times) });
      text = text.replace(from, () => to.repeat(Number(times)));
    }
  };
  if (typeof change === "function") replace(change(text));
  else {
    for (const [place, other] of Object.entries(change)) {
      const value = JSON.parse(text);
      if (JSON.stringify(value) !== text) throw new Error(`${baseId}: ${name} is not compact`);
      replace(json(withValue(value, place, isNamed(other) ? other.value : other)));
    }
  }
  return found;
};

const HOSTED = {
  config: "BRIDGE_INVALID_ARGUMENT",
  request: "BRIDGE_INVALID_ARGUMENT",
  answer: "BRIDGE_PROVIDER_INVALID_RESPONSE",
};
// What a check says when a case names no other code, by the document that changes first.
const REFUSALS = {
  quote: HOSTED,
  status: HOSTED,
  build: {
    ...HOSTED,
    request: "BRIDGE_QUOTE_MISMATCH",
    signedQuote: "BRIDGE_QUOTE_MISMATCH",
    answer: "BRIDGE_BUILD_INVALID",
  },
  prepareSourceSwap: {
    config: "BRIDGE_LOCAL_PLAN_INVALID",
    request: "BRIDGE_LOCAL_PLAN_INVALID",
    signedQuote: "BRIDGE_LOCAL_PLAN_INVALID",
    answer: "BRIDGE_LOCAL_PLAN_INVALID",
  },
  buildLocalUnsigned: {
    request: "BRIDGE_LOCAL_BUILD_INVALID",
    signedQuote: "BRIDGE_LOCAL_BUILD_INVALID",
    answer: "BRIDGE_SOURCE_RPC_INVALID_RESPONSE",
  },
};

/** The text with its first key twice. Only a reader that looks for that notices it. */
export const withKeyTwice = (text) => text.replace(/^\{("[^"]+":)/u, "{$1null,$1");

/** For a change that must still pass: the last value inside a limit. */
export const PASSES = { expected: "success" };

const describe = (value) => {
  if (value === MISSING) return "is missing";
  if (isNamed(value)) return value[NAME];
  return `is ${json(value)}`;
};

/**
 * One case. `changes` holds, by document, the new values by their place, or a function of the text.
 * With a `reason`, the error is that of a local step, and it names this reason.
 */
export const changed = (baseId, name, changes, { expected, reason, requests, status, untyped } = {}) => {
  const { method, answers } = BASES[baseId];
  const [document] = Object.keys(changes);
  const answered = answers.indexOf(document) + 1;
  const place = answered > 0 ? "answer" : document;
  const code = expected ?? REFUSALS[method][reason === undefined ? place : "request"];
  if (code === undefined) throw new Error(`${baseId}: no code for ${document}`);
  return {
    caseId: `${baseId}: ${name}`,
    base: baseId,
    replace: Object.entries(changes).flatMap(([text, change]) => replacements(baseId, text, change)),
    ...(status === undefined ? {} : { status }),
    ...(untyped ? { untyped } : {}),
    expected: code,
    ...(reason === undefined ? {} : { reason }),
    requests: requests ?? (code === "success" ? answers.length : answered),
  };
};

/** A case for every value of every place of one document. */
export const values = (baseId, document, places, options) =>
  Object.entries(places).flatMap(([place, list]) => list.map((value) =>
    changed(baseId, `${document} ${place} ${describe(value)}`, { [document]: { [place]: value } }, options)));

/** A case for every change of the text of one document. */
export const texts = (baseId, document, changes, options) =>
  Object.entries(changes).map(([name, change]) =>
    changed(baseId, `${document} ${name}`, { [document]: change }, options));
