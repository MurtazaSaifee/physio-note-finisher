/** One set of status words for a visit, on the calendar and on its own screen. */
export function appointmentStatusLabel(
  status: string,
  scheduledAt: string,
  now: Date = new Date(),
): string {
  if (status === "upcoming") {
    // The stored status does not change with the clock, so say so for past visits.
    return new Date(scheduledAt).getTime() < now.getTime() ? "Earlier today" : "Scheduled";
  }
  if (status === "completed") {
    return "Done";
  }
  return status.charAt(0).toUpperCase() + status.slice(1).toLowerCase();
}
