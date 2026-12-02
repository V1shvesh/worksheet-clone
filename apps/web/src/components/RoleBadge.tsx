import type { Role } from "@worksheet-clone/shared";

export const ROLE_LABELS: Record<Role, string> = {
  owner: "Owner",
  editor: "Editor",
  viewer: "Viewer",
};

/** A workbook role as a small coloured label (Owner, Editor, Viewer). */
export function RoleBadge({ role }: { role: Role }) {
  return <span className={`role-badge role-badge-${role}`}>{ROLE_LABELS[role]}</span>;
}
