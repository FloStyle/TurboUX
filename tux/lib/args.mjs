// Command line parsing shared by the dispatcher and the tests.
// Contract (SPEC section 4): argv -> { _: [positional...], flags: { name: value|true } }.

// Parse an argv array (without node and the script path).
// "--name value" and "--name=value" give a string; a flag that is followed by
// another flag or by nothing gives true. "--no-name" gives name=false so that a
// command can tell "not given" from "turned off". "--" ends flag parsing.
export function parseArgs(argv) {
  const out = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') { out._.push(...argv.slice(i + 1)); break; }
    if (a.startsWith('--') && a.length > 2) {
      const body = a.slice(2);
      const eq = body.indexOf('=');
      if (eq >= 0) { out.flags[body.slice(0, eq)] = body.slice(eq + 1); continue; }
      if (body.startsWith('no-')) { out.flags[body.slice(3)] = false; continue; }
      const next = argv[i + 1];
      if (next !== undefined && !(next.startsWith('--') && next.length > 2)) { out.flags[body] = next; i++; }
      else out.flags[body] = true;
      continue;
    }
    out._.push(a);
  }
  return out;
}

// "1920x1080" -> [1920, 1080]. Returns null for a bad value so the caller can fail with a clear message.
export function parseSize(v) {
  const m = /^(\d+)\s*[xX]\s*(\d+)$/.exec(String(v || '').trim());
  return m ? [Number(m[1]), Number(m[2])] : null;
}

// "a,b, c" -> ['a','b','c']; true or empty -> [].
export function parseList(v) {
  if (v === undefined || v === null || v === true || v === false) return [];
  return String(v).split(',').map(s => s.trim()).filter(Boolean);
}
