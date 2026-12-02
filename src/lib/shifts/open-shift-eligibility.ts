export type EmployeeStoreAssignment = {
  store_id: string;
  valid_from: string;
  valid_to: string | null;
};

export function canOpenForEmployeeAtAvailableStore(
  assignments: EmployeeStoreAssignment[],
  primaryStoreId: string | null,
  availableStoreIds: Set<string>,
  shiftDate: string,
) {
  if (assignments.length > 0) {
    return assignments.some((assignment) =>
      assignment.valid_from <= shiftDate
      && (!assignment.valid_to || assignment.valid_to >= shiftDate)
      && availableStoreIds.has(assignment.store_id));
  }

  return primaryStoreId ? availableStoreIds.has(primaryStoreId) : true;
}
