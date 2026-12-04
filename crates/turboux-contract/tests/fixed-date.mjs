// Preload for make-expected.mjs: `new Date()` and `Date.now()` give one fixed time, so the
// reference outputs carry the same date as the Rust test runs. Dates read from data are kept.
const FIXED = Date.parse('2026-01-02T03:04:05.678Z');
const RealDate = Date;
class FixedDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(FIXED);
    else super(...args);
  }
  static now() { return FIXED; }
}
globalThis.Date = FixedDate;
