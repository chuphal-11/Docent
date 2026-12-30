import { describe, expect, it } from "vitest";

import {
  DEFAULT_AFTER_LOGIN,
  MIN_PASSWORD_LENGTH,
  SET_PASSWORD_PATH,
  asOtpType,
  callbackTarget,
  isAuthPagePath,
  isProtectedPath,
  linkErrorMessage,
  loginHref,
  signupHref,
  parseHashParams,
  safeNext,
  validateNewPassword,
} from "@/lib/auth";

describe("safeNext", () => {
  it("keeps same-site relative paths", () => {
    expect(safeNext("/app/library?x=1")).toBe("/app/library?x=1");
    expect(safeNext("%2Fapp%2Fc%2F123")).toBe("/app/c/123");
  });

  it.each([
    [null],
    [undefined],
    [""],
    ["https://evil.example"],
    ["//evil.example"],
    ["/\\evil.example"],
    ["app"],
    ["/login"],
    ["/login?next=/app"],
    ["/signup"],
    ["/signup?next=/app"],
    ["/auth/callback?code=1"],
    ["%E0%A4%A"],
    ["/app\u0000"],
  ])("rejects %j", (value) => {
    expect(safeNext(value as string | null | undefined)).toBe(DEFAULT_AFTER_LOGIN);
  });

  it("uses a custom fallback", () => {
    expect(safeNext("//x", "/elsewhere")).toBe("/elsewhere");
  });
});

describe("isProtectedPath", () => {
  it("protects the workspace and set-password", () => {
    expect(isProtectedPath("/app")).toBe(true);
    expect(isProtectedPath("/app/library/abc")).toBe(true);
    expect(isProtectedPath("/auth/set-password")).toBe(true);
    expect(isProtectedPath("/")).toBe(false);
    expect(isProtectedPath("/login")).toBe(false);
    expect(isProtectedPath("/apple")).toBe(false);
    expect(isProtectedPath("/share/abc")).toBe(true);
  });
});

describe("loginHref", () => {
  it("encodes a safe next and drops unsafe ones", () => {
    expect(loginHref("/app/c/1")).toBe("/login?next=%2Fapp%2Fc%2F1");
    expect(loginHref("//evil")).toBe("/login");
    expect(loginHref()).toBe("/login");
  });
});

describe("auth pages", () => {
  it("treats /login and /signup as public auth pages", () => {
    expect(isAuthPagePath("/login")).toBe(true);
    expect(isAuthPagePath("/signup")).toBe(true);
    expect(isAuthPagePath("/signups")).toBe(false);
    expect(isProtectedPath("/signup")).toBe(false);
  });

  it("builds sign-up links that keep a safe next", () => {
    expect(signupHref("/app/c/1")).toBe("/signup?next=%2Fapp%2Fc%2F1");
    expect(signupHref("https://evil")).toBe("/signup");
    expect(signupHref()).toBe("/signup");
  });
});

describe("callbackTarget / linkErrorMessage", () => {
  it("sends sign-up confirmations to next, invites and recovery to set-password", () => {
    expect(callbackTarget("signup", "/app/library")).toBe("/app/library");
    expect(callbackTarget("email", null)).toBe(DEFAULT_AFTER_LOGIN);
    expect(callbackTarget(null, "/app")).toBe("/app");
    expect(callbackTarget("invite", null)).toBe(SET_PASSWORD_PATH);
    expect(callbackTarget("recovery", "//evil")).toBe(SET_PASSWORD_PATH);
    expect(callbackTarget("signup", "/signup")).toBe(DEFAULT_AFTER_LOGIN);
  });

  it("explains expired links without mentioning invites", () => {
    expect(linkErrorMessage("otp_expired", "Email+link+is+invalid")).toMatch(/expired/);
    expect(linkErrorMessage("otp_expired", null)).not.toMatch(/invite/i);
    expect(linkErrorMessage(null, "Access+denied")).toBe("Access denied");
  });
});

describe("parseHashParams / asOtpType", () => {
  it("reads implicit-flow fragments", () => {
    expect(parseHashParams("#access_token=a&refresh_token=b&type=invite")).toEqual({
      access_token: "a",
      refresh_token: "b",
      type: "invite",
    });
    expect(parseHashParams("")).toEqual({});
    expect(parseHashParams("error=access_denied&error_code=otp_expired")).toMatchObject({
      error_code: "otp_expired",
    });
  });

  it("accepts only known OTP types", () => {
    expect(asOtpType("recovery")).toBe("recovery");
    expect(asOtpType("invite")).toBe("invite");
    expect(asOtpType("signup")).toBe("signup");
    expect(asOtpType("email")).toBe("email");
    expect(asOtpType("bogus")).toBeNull();
    expect(asOtpType(null)).toBeNull();
  });
});

describe("validateNewPassword", () => {
  it("checks length then match", () => {
    const short = "a".repeat(MIN_PASSWORD_LENGTH - 1);
    expect(validateNewPassword(short, short)).toMatch(/at least/);
    expect(validateNewPassword("abcdefgh", "abcdefgx")).toMatch(/match/);
    expect(validateNewPassword("abcdefgh", "abcdefgh")).toBeNull();
  });
});
