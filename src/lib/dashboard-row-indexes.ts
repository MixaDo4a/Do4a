export function groupDashboardRows<K, Row>(
  rows: Iterable<Row>,
  keyOf: (row: Row) => K,
): Map<K, Row[]> {
  const groups = new Map<K, Row[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const group = groups.get(key);
    if (group) group.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

export function indexDashboardParticipants<Shift, Participant, Row>(
  shifts: Iterable<Shift>,
  participantsOf: (shift: Shift) => Iterable<Participant>,
  employeeOf: (participant: Participant) => string,
  project: (shift: Shift, participant: Participant) => Row,
): Map<string, Row[]> {
  const byEmployee = new Map<string, Row[]>();
  for (const shift of shifts) {
    const seen = new Set<string>();
    for (const participant of participantsOf(shift)) {
      const employeeId = employeeOf(participant);
      // Matches find() in the former per-employee traversal: first row wins.
      if (seen.has(employeeId)) continue;
      seen.add(employeeId);
      const row = project(shift, participant);
      const group = byEmployee.get(employeeId);
      if (group) group.push(row);
      else byEmployee.set(employeeId, [row]);
    }
  }
  return byEmployee;
}
