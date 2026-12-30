export const siteUrl = (process.env.NEXT_PUBLIC_SITE_URL || "http://localhost:3000").replace(/\/$/, "");

export const siteConfig = {
  name: "Docent",
  tagline: "Your documents, guided.",
  description:
    "Ask questions of your documents in plain language and get answers with citations you can verify, passage by passage.",
};
