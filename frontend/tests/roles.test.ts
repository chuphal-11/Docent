import { describe, expect, it } from "vitest";

import {
  canEditLibrary,
  canManageLibrary,
  canViewPath,
  defaultUploadLibrary,
  hasLibraryRole,
  isAdminPath,
  isAdminRole,
  libraryRoleLabel,
  roleLabel,
  visibleNavItems,
} from "@/lib/roles";
import type { LibraryRole } from "@/lib/types";

describe("platform role", () => {
  it("only admins are admins", () => {
    expect(isAdminRole("admin")).toBe(true);
    expect(isAdminRole("member")).toBe(false);
    expect(isAdminRole(null)).toBe(false);
    expect(roleLabel("admin")).toBe("Admin");
    expect(roleLabel("member")).toBe("Member");
    expect(roleLabel(undefined)).toBe("—");
  });

  it("gates /app/admin only", () => {
    expect(isAdminPath("/app/admin")).toBe(true);
    expect(isAdminPath("/app/admin/users")).toBe(true);
    expect(isAdminPath("/app/administrator")).toBe(false);
    expect(isAdminPath(null)).toBe(false);
    expect(canViewPath("/app/admin", "member")).toBe(false);
    expect(canViewPath("/app/admin", "admin")).toBe(true);
    expect(canViewPath("/app/library", "member")).toBe(true);
    expect(canViewPath("/app/admin", null)).toBe(false);
  });

  it("hides admin-only nav items from members", () => {
    const items = [{ key: "chat" }, { key: "admin", adminOnly: true }, { key: "settings", adminOnly: false }];
    expect(visibleNavItems(items, "member").map((i) => i.key)).toEqual(["chat", "settings"]);
    expect(visibleNavItems(items, null).map((i) => i.key)).toEqual(["chat", "settings"]);
    expect(visibleNavItems(items, "admin").map((i) => i.key)).toEqual(["chat", "admin", "settings"]);
  });
});

describe("library role", () => {
  it("orders viewer < editor < owner", () => {
    expect(hasLibraryRole("owner", "editor")).toBe(true);
    expect(hasLibraryRole("editor", "editor")).toBe(true);
    expect(hasLibraryRole("viewer", "editor")).toBe(false);
    expect(hasLibraryRole(null, "viewer")).toBe(false);
  });

  it.each<[LibraryRole | null, boolean, boolean]>([
    ["owner", true, true],
    ["editor", true, false],
    ["viewer", false, false],
    [null, false, false],
  ])("%s: edit=%s manage=%s", (role, edit, manage) => {
    expect(canEditLibrary(role)).toBe(edit);
    expect(canManageLibrary(role)).toBe(manage);
  });

  it("labels", () => {
    expect(libraryRoleLabel("owner")).toBe("Owner");
    expect(libraryRoleLabel("editor")).toBe("Can edit");
    expect(libraryRoleLabel("viewer")).toBe("Can view");
    expect(libraryRoleLabel(null)).toBe("No access");
  });

  it("picks the default upload library: owned, else editable, else none", () => {
    const lib = (id: string, my_role: LibraryRole) => ({ id, my_role });
    expect(defaultUploadLibrary([lib("v", "viewer"), lib("e", "editor"), lib("o", "owner")])?.id).toBe("o");
    expect(defaultUploadLibrary([lib("v", "viewer"), lib("e", "editor")])?.id).toBe("e");
    expect(defaultUploadLibrary([lib("v", "viewer")])).toBeNull();
    expect(defaultUploadLibrary([])).toBeNull();
  });
});
