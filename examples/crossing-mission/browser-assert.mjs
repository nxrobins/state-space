/** Stands in for `node:assert/strict` in the browser bundle. The crossing scripts the mission
 * shares with its Node client reach only `assert(value, message)`; the replay helper that
 * compares deeply is never bundled. */
export default function assert(value, message) {
  if (!value) throw Error(message ?? 'Assertion failed.');
}
