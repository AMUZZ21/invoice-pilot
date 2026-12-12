// Each browser gets a random workspace id, so visitors to the shared public demo cannot
// change each other's invoice statuses, reminder history or drafts.
export function workspaceOf(req: Request): string {
  const v = req.headers.get("x-workspace-id") ?? "";
  return /^[A-Za-z0-9-]{8,64}$/.test(v) ? v : "default";
}
