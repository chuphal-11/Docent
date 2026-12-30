import { describe, expect, it, vi } from "vitest";

import {
  friendlySignInError,
  friendlySignUpError,
  isEmailNotConfirmed,
  passwordStrength,
  performSignUp,
  signUpOutcome,
  signUpRedirectUrl,
  validateSignUp,
  type SignUpClient,
} from "@/lib/signup";

describe("friendlySignUpError", () => {
  it.each([
    [{ code: "user_already_exists", message: "User already registered" }, /already exists/],
    [{ message: "User already registered" }, /already exists/],
    [{ code: "email_exists", message: "x" }, /already exists/],
    [{ code: "weak_password", message: "Password should be at least 8 characters." }, /too weak/],
    [{ message: "Password should contain at least one character of each: abc" }, /too weak/],
    [{ code: "over_email_send_rate_limit", message: "email rate limit exceeded", status: 429 }, /Too many/],
    [{ message: "For security purposes, you can only request this after 42 seconds." }, /Too many/],
    [{ status: 429, message: "" }, /Too many/],
    [{ code: "signup_disabled", message: "Signups not allowed for this instance" }, /turned off/],
    [{ message: "Signups not allowed for this instance" }, /turned off/],
    [{ code: "email_address_invalid", message: 'Email address "a@b" is invalid' }, /doesn't look right/],
    [{ message: "Failed to fetch" }, /Couldn't reach/],
  ])("maps %j", (err, expected) => {
    expect(friendlySignUpError(err)).toMatch(expected);
  });

  it("says sign-up is off in the wording the site uses", () => {
    expect(friendlySignUpError({ code: "signup_disabled" })).toBe(
      "Sign-up is currently turned off — contact the site owner.",
    );
  });

  it("falls back to the raw message, then a generic one", () => {
    expect(friendlySignUpError({ message: "Something odd" })).toBe("Something odd");
    expect(friendlySignUpError(null)).toMatch(/Sign-up failed/);
  });
});

describe("friendlySignInError / isEmailNotConfirmed", () => {
  it("points unconfirmed accounts to the confirmation email", () => {
    const err = { code: "email_not_confirmed", message: "Email not confirmed" };
    expect(friendlySignInError(err)).toMatch(/confirmation link we emailed/);
    expect(friendlySignInError(err)).not.toMatch(/invite/i);
    expect(isEmailNotConfirmed(err)).toBe(true);
    expect(isEmailNotConfirmed({ message: "Email not confirmed" })).toBe(true);
    expect(isEmailNotConfirmed({ message: "Invalid login credentials" })).toBe(false);
  });

  it("maps bad credentials and rate limits", () => {
    expect(friendlySignInError({ message: "Invalid login credentials" })).toMatch(/don't match/);
    expect(friendlySignInError({ code: "over_request_rate_limit", status: 429 })).toMatch(/Too many/);
  });
});

describe("validateSignUp / passwordStrength", () => {
  const ok = { name: "", email: "a@b.co", password: "abcdefgh", confirm: "abcdefgh" };
  it("checks email, length and match", () => {
    expect(validateSignUp(ok)).toBeNull();
    expect(validateSignUp({ ...ok, email: " " })).toMatch(/Enter your email/);
    expect(validateSignUp({ ...ok, email: "nope" })).toMatch(/doesn't look right/);
    expect(validateSignUp({ ...ok, password: "short", confirm: "short" })).toMatch(/at least 8/);
    expect(validateSignUp({ ...ok, confirm: "abcdefgx" })).toMatch(/match/);
  });

  it("grades passwords", () => {
    expect(passwordStrength("").score).toBe(0);
    expect(passwordStrength("abc").label).toMatch(/5 more characters/);
    expect(passwordStrength("abcdefg").label).toMatch(/1 more character needed/);
    expect(passwordStrength("abcdefgh").score).toBe(1);
    expect(passwordStrength("abcdefghij").score).toBe(2);
    expect(passwordStrength("Abcdefgh1!").score).toBe(3);
    expect(passwordStrength("a".repeat(14)).score).toBe(3);
  });
});

describe("signUpOutcome", () => {
  it("signs in when Supabase returns a session (Confirm email OFF)", () => {
    expect(
      signUpOutcome({ session: { access_token: "t" }, user: { identities: [{}] } }, null, "a@b.co"),
    ).toEqual({
      kind: "signed-in",
    });
  });

  it("asks to check email when there is no session (Confirm email ON)", () => {
    expect(signUpOutcome({ session: null, user: { identities: [{}] } }, null, " a@b.co ")).toEqual({
      kind: "confirm-email",
      email: "a@b.co",
    });
  });

  it("treats an obfuscated existing user (no identities) like a new one", () => {
    expect(signUpOutcome({ session: null, user: { identities: [] } }, null, "a@b.co").kind).toBe(
      "confirm-email",
    );
  });

  it("reports errors", () => {
    expect(signUpOutcome({ session: null, user: null }, { code: "signup_disabled" }, "a@b.co")).toEqual({
      kind: "error",
      message: "Sign-up is currently turned off — contact the site owner.",
    });
  });
});

describe("performSignUp", () => {
  const input = { name: "  Ada  ", email: " ada@example.com ", password: "abcdefgh1", confirm: "abcdefgh1" };
  const fake = (result: Awaited<ReturnType<SignUpClient["auth"]["signUp"]>>) => {
    const signUp = vi.fn<SignUpClient["auth"]["signUp"]>(async () => result);
    return { client: { auth: { signUp } } as SignUpClient, signUp };
  };

  it("sends the trimmed email, the name as full_name and the callback redirect", async () => {
    const { client, signUp } = fake({ data: { session: { x: 1 }, user: {} }, error: null });
    const out = await performSignUp(client, input, { origin: "https://docent.test/", next: "/app/library" });
    expect(out).toEqual({ kind: "signed-in" });
    expect(signUp).toHaveBeenCalledWith({
      email: "ada@example.com",
      password: "abcdefgh1",
      options: {
        emailRedirectTo: "https://docent.test/auth/callback?next=%2Fapp%2Flibrary",
        data: { full_name: "Ada" },
      },
    });
  });

  it("omits the name when it's blank and returns confirm-email without a session", async () => {
    const { client, signUp } = fake({ data: { session: null, user: { identities: [{}] } }, error: null });
    const out = await performSignUp(client, { ...input, name: " " }, { origin: "http://x", next: "/app" });
    expect(out).toEqual({ kind: "confirm-email", email: "ada@example.com" });
    expect(signUp.mock.calls[0][0].options?.data).toBeUndefined();
  });

  it("doesn't call Supabase when the form is invalid", async () => {
    const { client, signUp } = fake({ data: null, error: null });
    const out = await performSignUp(
      client,
      { ...input, confirm: "other" },
      { origin: "http://x", next: "/app" },
    );
    expect(out.kind).toBe("error");
    expect(signUp).not.toHaveBeenCalled();
  });

  it("maps errors and thrown network failures", async () => {
    const { client } = fake({ data: null, error: { code: "weak_password", message: "weak" } });
    expect(await performSignUp(client, input, { origin: "http://x", next: "/app" })).toMatchObject({
      kind: "error",
      message: expect.stringMatching(/too weak/),
    });
    const throwing = {
      auth: {
        signUp: async () => {
          throw new TypeError("Failed to fetch");
        },
      },
    } as SignUpClient;
    expect(await performSignUp(throwing, input, { origin: "http://x", next: "/app" })).toMatchObject({
      message: expect.stringMatching(/Couldn't reach/),
    });
  });

  it("builds the redirect URL", () => {
    expect(signUpRedirectUrl("http://localhost:3000", "/app")).toBe(
      "http://localhost:3000/auth/callback?next=%2Fapp",
    );
  });
});
