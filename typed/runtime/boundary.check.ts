// Compile-time checks of the trust boundary (type check only; no bundle imports this file).
// A message names a state ID; it can never be run as a project expression. Each call below is
// marked as an expected error: when one compiles, the type check fails.

import { evalProject, runProject, type ProjectExpression } from './config';
import { parseMessage } from './messages';

export function boundaryChecks(data: unknown): void {
  const m = parseMessage(data);
  if (!m || m.tux !== 'enter') return;
  // @ts-expect-error a state ID from a message is not a project expression
  evalProject(m.state);
  // @ts-expect-error a plain string is not a project expression
  runProject('1 + 1');
  // @ts-expect-error a message string cannot be given the expression type by assignment
  const e: ProjectExpression = m.state;
  void e;
}
