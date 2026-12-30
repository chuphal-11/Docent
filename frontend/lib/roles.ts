import type { Library, LibraryRole, Role } from "./types";

/**
 * Role gating. The server enforces every rule (403 / 404); these helpers only decide
 * what the UI offers, so nobody sees controls that would fail.
 *
 * Two separate kinds of role:
 * - the platform role (`/me`): "admin" sees the Admin area (users, stats, audit) and
 *   nothing else extra; admins have no implicit access to other people's libraries;
 * - the library role (`my_role`): viewer < editor < owner, per library.
 */

export function isAdminRole(role: Role | null | undefined): boolean {
  return role === "admin";
}

/** /app/admin and everything under it. */
export function isAdminPath(pathname: string | null | undefined): boolean {
  return pathname === "/app/admin" || (pathname?.startsWith("/app/admin/") ?? false);
}

export function canViewPath(pathname: string | null | undefined, role: Role | null | undefined): boolean {
  return !isAdminPath(pathname) || isAdminRole(role);
}

/** Nav entries flagged `adminOnly` are dropped for members. */
export function visibleNavItems<T extends { adminOnly?: boolean }>(
  items: readonly T[],
  role: Role | null | undefined,
): T[] {
  return items.filter((item) => !item.adminOnly || isAdminRole(role));
}

export function roleLabel(role: Role | null | undefined): string {
  return role === "admin" ? "Admin" : role === "member" ? "Member" : "—";
}

// ---------------------------------------------------------------- libraries

const RANK: Record<LibraryRole, number> = { viewer: 1, editor: 2, owner: 3 };

export function hasLibraryRole(role: LibraryRole | null | undefined, atLeast: LibraryRole): boolean {
  return role ? RANK[role] >= RANK[atLeast] : false;
}

/** Upload, new versions, set current, archive, rename and delete documents. */
export function canEditLibrary(role: LibraryRole | null | undefined): boolean {
  return hasLibraryRole(role, "editor");
}

/** Rename/delete the library and manage its members. */
export function canManageLibrary(role: LibraryRole | null | undefined): boolean {
  return role === "owner";
}

export function libraryRoleLabel(role: LibraryRole | null | undefined): string {
  return role === "owner"
    ? "Owner"
    : role === "editor"
      ? "Can edit"
      : role === "viewer"
        ? "Can view"
        : "No access";
}

/**
 * Where a drop of files lands when no library is open: the first library the user
 * owns, else the first they can edit, else nowhere.
 */
export function defaultUploadLibrary<T extends Pick<Library, "my_role">>(libraries: readonly T[]): T | null {
  return (
    libraries.find((l) => l.my_role === "owner") ?? libraries.find((l) => canEditLibrary(l.my_role)) ?? null
  );
}
