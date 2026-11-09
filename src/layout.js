// Stable best-effort navigation progression, not a recorded temporal history.
export function arrangeFrames(raw) {
  const byId = new Map(raw.screens.map(screen => [screen.id, screen]));
  const actions = new Map(raw.actions.map(action => [action.id, action]));
  const positions = {}, visited = new Set();
  let nextLane = 1;
  function targets(screen, primary) {
    const controls = screen.controls.flatMap(item => item.type === 'tabs' ? item.tabs.flatMap(tab => tab.controls) : [item]);
    const ids = primary
      ? [...controls.map(control => control.action), screen.bindings?.activate, screen.bindings?.['next-tab']]
      : [...controls.map(control => control.action), ...Object.values(screen.bindings ?? {}), screen.pause, screen.back];
    return [...new Set(ids.filter(Boolean).flatMap(id => actions.get(id)?.rules.flatMap(rule => rule.effects.filter(effect => effect.screen).map(effect => effect.screen)) ?? []))]
      .filter(id => byId.has(id) && id !== screen.id && (!primary || byId.get(id).kind !== 'modal')); 
  }
  function walk(start, depth, lane, primary) {
    const queue = [{ id: start, depth, lane }];
    if (!visited.has(start)) { visited.add(start); positions[start] = { x: depth * 650, y: lane * 360 }; }
    while (queue.length) {
      const item = queue.shift();
      let first = true;
      for (const id of targets(byId.get(item.id), primary)) {
        if (visited.has(id)) continue; // Cycles/back-links never increase rank.
        const branch = first ? item.lane : nextLane++; first = false;
        visited.add(id); positions[id] = { x: (item.depth + 1) * 650, y: branch * 360 };
        queue.push({ id, depth: item.depth + 1, lane: branch });
      }
    }
  }
  walk(raw.start, 0, 0, true);
  // Global/modal/secondary entry points get separate branch lanes after main progression.
  for (const screen of raw.screens) {
    if (!visited.has(screen.id)) continue;
    for (const id of targets(screen, false)) if (!visited.has(id)) walk(id, Math.round(positions[screen.id].x / 650) + 1, nextLane++, true);
  }
  // Disconnected screens remain explicit independent lanes, never fabricated edges.
  for (const screen of raw.screens) if (!visited.has(screen.id)) walk(screen.id, 0, nextLane++, true);
  return positions;
}
