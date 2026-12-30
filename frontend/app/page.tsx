import {
  BookOpenCheck,
  FileStack,
  Gauge,
  Layers,
  MessageSquareText,
  Quote,
  ScanSearch,
  ShieldCheck,
  Upload,
  Zap,
} from "lucide-react";

import { Logo } from "@/components/brand/logo";
import { Faq } from "@/components/landing/faq";
import { HeroDemo } from "@/components/landing/hero-demo";
import { PrimaryCta } from "@/components/landing/nav-auth-button";
import { Reveal } from "@/components/landing/reveal";
import { SiteNav } from "@/components/landing/site-nav";
import { Button } from "@/components/ui/button";

export const metadata = {
  title: { absolute: "Docent · Your documents, guided" },
};

const TRUST = [
  "Hybrid BM25 + vector retrieval",
  "Every claim cited",
  "Streaming answers",
  "Retrieval metrics you can inspect",
];

const STEPS = [
  {
    icon: Upload,
    title: "Upload",
    body: "Drop in PDFs, Word files, slide decks, HTML or Markdown. Docent parses them, keeps headings and pages, and indexes every passage.",
  },
  {
    icon: MessageSquareText,
    title: "Ask",
    body: "Ask in plain language, the way you would ask a colleague. Answers stream in as they are written, grounded only in your documents.",
  },
  {
    icon: BookOpenCheck,
    title: "Verify",
    body: "Each claim carries a numbered citation. Open it to read the source passage with the cited sentence highlighted.",
  },
];

const FEATURES = [
  {
    icon: Layers,
    title: "Hybrid retrieval",
    body: "Keyword search (BM25) and semantic vectors run together, so exact terms and paraphrases are both found.",
  },
  {
    icon: Quote,
    title: "Passage-level citations",
    body: "Citations point to the passage that supports a claim, not just the file it came from.",
  },
  {
    icon: Zap,
    title: "Streaming answers",
    body: "The first words arrive in well under a second, and the rest follow as they are generated.",
  },
  {
    icon: FileStack,
    title: "Formats you already use",
    body: "PDF, DOCX, PPTX, HTML and Markdown, with structure-aware chunking that follows headings.",
  },
  {
    icon: ScanSearch,
    title: "Reranked for relevance",
    body: "A reranking step reorders candidate passages so the most useful context reaches the model.",
  },
  {
    icon: ShieldCheck,
    title: "Says when it doesn't know",
    body: "If your documents don't answer a question, Docent tells you rather than inventing an answer.",
  },
];

const METRICS = [
  { label: "Retrieval", value: "142", unit: "ms", bar: 18 },
  { label: "Rerank", value: "64", unit: "ms", bar: 8 },
  { label: "First token", value: "381", unit: "ms", bar: 46 },
  { label: "Generation", value: "1.84", unit: "s", bar: 100 },
];

function SectionHeading({
  eyebrow,
  title,
  lede,
  id,
}: {
  eyebrow: string;
  title: string;
  lede?: string;
  id: string;
}) {
  return (
    <div className="mx-auto max-w-2xl text-center">
      <p className="text-sm font-medium uppercase tracking-[0.14em] text-brass">{eyebrow}</p>
      <h2 id={id} className="mt-3 text-balance font-serif text-3xl font-semibold tracking-tight sm:text-4xl">
        {title}
      </h2>
      {lede && <p className="mt-4 text-pretty text-lg leading-relaxed text-muted-foreground">{lede}</p>}
    </div>
  );
}

export default function LandingPage() {
  return (
    <>
      <SiteNav />
      <main id="main" tabIndex={-1} className="overflow-x-clip focus:outline-none">
        {/* Hero */}
        <section aria-labelledby="hero-title" className="relative">
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[640px] bg-[radial-gradient(60%_50%_at_50%_0%,hsl(var(--primary)/0.10),transparent_70%)]"
          />
          <div className="mx-auto grid max-w-6xl items-center gap-14 px-4 pb-20 pt-14 sm:px-6 sm:pt-20 lg:grid-cols-[1.05fr_1fr] lg:gap-12 lg:pb-28 lg:pt-24">
            <div className="text-center lg:text-left">
              <p className="inline-flex items-center gap-2 rounded-full border bg-card px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm">
                <span className="size-1.5 rounded-full bg-success" aria-hidden />
                Answers grounded in your own files
              </p>
              <h1
                id="hero-title"
                className="mt-6 text-balance font-serif text-5xl font-semibold leading-[1.05] tracking-tight sm:text-6xl lg:text-7xl"
              >
                Your documents, <em className="font-medium italic text-primary">guided.</em>
              </h1>
              <p className="mx-auto mt-6 max-w-xl text-pretty text-lg leading-relaxed text-muted-foreground sm:text-xl lg:mx-0">
                Ask questions in plain language. Get answers with citations you can verify, passage by
                passage.
              </p>
              <div className="mt-9 flex flex-col items-stretch justify-center gap-3 sm:flex-row sm:items-center lg:justify-start">
                <PrimaryCta signedOutLabel="Get started free" signedInLabel="Start asking" />
                <Button asChild size="lg" variant="outline" className="h-12 rounded-full px-7 text-base">
                  <a href="#how">See how it works</a>
                </Button>
              </div>
            </div>
            <HeroDemo />
          </div>
        </section>

        {/* Trust strip */}
        <section aria-label="Highlights" className="border-y bg-card/60">
          <ul className="mx-auto grid max-w-6xl grid-cols-1 gap-x-8 gap-y-3 px-4 py-6 text-sm text-muted-foreground sm:grid-cols-2 sm:px-6 lg:flex lg:items-center lg:justify-between">
            {TRUST.map((t) => (
              <li key={t} className="flex items-center gap-2.5">
                <span className="size-1.5 shrink-0 rotate-45 bg-brass" aria-hidden />
                {t}
              </li>
            ))}
          </ul>
        </section>

        {/* How it works */}
        <section id="how" aria-labelledby="how-title" className="scroll-mt-20 px-4 py-24 sm:px-6 sm:py-28">
          <div className="mx-auto max-w-6xl">
            <SectionHeading
              id="how-title"
              eyebrow="How it works"
              title="Three steps from a pile of files to an answer you can trust"
            />
            <ol className="mt-16 grid gap-6 md:grid-cols-3">
              {STEPS.map((s, i) => (
                <li key={s.title}>
                  <Reveal delay={i * 0.08} className="h-full">
                    <div className="relative h-full rounded-2xl border bg-card p-7 shadow-sm">
                      <div className="flex items-center justify-between">
                        <span className="flex size-12 items-center justify-center rounded-xl bg-primary/10 text-primary">
                          <s.icon className="size-6" aria-hidden />
                        </span>
                        <span className="font-serif text-4xl font-semibold text-border" aria-hidden>
                          0{i + 1}
                        </span>
                      </div>
                      <h3 className="mt-6 font-serif text-2xl font-semibold">
                        <span className="sr-only">Step {i + 1}: </span>
                        {s.title}
                      </h3>
                      <p className="mt-3 leading-relaxed text-muted-foreground">{s.body}</p>
                    </div>
                  </Reveal>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Features */}
        <section
          id="features"
          aria-labelledby="features-title"
          className="scroll-mt-20 border-y bg-muted/40 px-4 py-24 sm:px-6 sm:py-28"
        >
          <div className="mx-auto max-w-6xl">
            <SectionHeading
              id="features-title"
              eyebrow="Features"
              title="Built for answers you can check"
              lede="Docent is a careful reader: it finds the right passages first, then writes only what they support."
            />
            <ul className="mt-16 grid gap-px overflow-hidden rounded-2xl border bg-border sm:grid-cols-2 lg:grid-cols-3">
              {FEATURES.map((f) => (
                <li key={f.title} className="bg-card p-7">
                  <f.icon className="size-6 text-primary" aria-hidden />
                  <h3 className="mt-5 text-lg font-semibold">{f.title}</h3>
                  <p className="mt-2 leading-relaxed text-muted-foreground">{f.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </section>

        {/* Transparency */}
        <section aria-labelledby="transparency-title" className="px-4 py-24 sm:px-6 sm:py-28">
          <div className="mx-auto grid max-w-6xl items-center gap-14 lg:grid-cols-2">
            <div>
              <p className="text-sm font-medium uppercase tracking-[0.14em] text-brass">Transparency</p>
              <h2
                id="transparency-title"
                className="mt-3 text-balance font-serif text-3xl font-semibold tracking-tight sm:text-4xl"
              >
                Nothing hidden behind the answer
              </h2>
              <p className="mt-4 text-pretty text-lg leading-relaxed text-muted-foreground">
                Every response comes with its retrieval details: how passages were found, how long each stage
                took, and which model wrote the reply. Open them when you want to know why an answer says what
                it says.
              </p>
              <ul className="mt-8 space-y-3 text-muted-foreground">
                {[
                  "Retrieval mode and number of context passages",
                  "Latency per stage, including time to first token",
                  "Reranking on or off, and the model in use",
                ].map((t) => (
                  <li key={t} className="flex gap-3">
                    <Gauge className="mt-0.5 size-5 shrink-0 text-primary" aria-hidden />
                    {t}
                  </li>
                ))}
              </ul>
            </div>

            <Reveal>
              <figure
                className="rounded-2xl border bg-card p-5 shadow-md sm:p-6"
                aria-label="Example retrieval details for one answer"
              >
                <figcaption className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <Gauge className="size-4 text-primary" aria-hidden /> Retrieval details
                  </span>
                  <span className="flex flex-wrap gap-1.5 font-mono text-[11px]">
                    <span className="rounded-full bg-accent px-2 py-0.5 text-accent-foreground">hybrid</span>
                    <span className="rounded-full bg-accent px-2 py-0.5 text-accent-foreground">rerank</span>
                    <span className="rounded-full bg-secondary px-2 py-0.5 text-secondary-foreground">
                      8 passages
                    </span>
                  </span>
                </figcaption>
                <dl className="mt-5 grid grid-cols-2 gap-3">
                  {METRICS.map((m) => (
                    <div key={m.label} className="rounded-xl border bg-background p-4">
                      <dt className="text-xs text-muted-foreground">{m.label}</dt>
                      <dd className="mt-1 font-mono text-2xl font-medium tabular-nums">
                        {m.value}
                        <span className="ml-1 text-sm text-muted-foreground">{m.unit}</span>
                      </dd>
                      <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                        <div className="h-full rounded-full bg-primary/70" style={{ width: `${m.bar}%` }} />
                      </div>
                    </div>
                  ))}
                </dl>
                <div className="mt-4 rounded-xl bg-muted/70 p-4 font-mono text-xs leading-relaxed text-muted-foreground">
                  <div>
                    <span className="text-primary">bm25</span> 12 hits ·{" "}
                    <span className="text-primary">vector</span> 12 hits · fused → 8
                  </div>
                  <div className="mt-1">total 2.43 s · 3 documents searched</div>
                </div>
              </figure>
            </Reveal>
          </div>
        </section>

        {/* FAQ */}
        <section
          id="faq"
          aria-labelledby="faq-title"
          className="scroll-mt-20 border-t bg-muted/40 px-4 py-24 sm:px-6 sm:py-28"
        >
          <div className="mx-auto max-w-3xl">
            <SectionHeading id="faq-title" eyebrow="FAQ" title="Questions, answered" />
            <div className="mt-12">
              <Faq />
            </div>
          </div>
        </section>

        {/* Final CTA */}
        <section aria-labelledby="cta-title" className="px-4 py-20 sm:px-6 sm:py-24">
          <div className="relative mx-auto max-w-6xl overflow-hidden rounded-3xl bg-primary px-6 py-16 text-center text-primary-foreground sm:px-12">
            <div
              aria-hidden
              className="pointer-events-none absolute -right-24 -top-24 size-72 rounded-full border-[28px] border-primary-foreground/10"
            />
            <div
              aria-hidden
              className="pointer-events-none absolute -bottom-32 -left-20 size-80 rounded-full border-[28px] border-primary-foreground/5"
            />
            <h2
              id="cta-title"
              className="relative text-balance font-serif text-3xl font-semibold sm:text-5xl"
            >
              Bring your documents. Leave with answers.
            </h2>
            <p className="relative mx-auto mt-4 max-w-xl text-lg opacity-90">
              Sign up, upload a file and ask your first question in under a minute.
            </p>
            <PrimaryCta
              signedOutLabel="Create a free account"
              signedInLabel="Start asking"
              className="relative mt-8 bg-primary-foreground px-8 text-primary hover:bg-primary-foreground/90"
            />
          </div>
        </section>
      </main>

      <footer className="border-t">
        <div className="mx-auto flex max-w-6xl flex-col items-center justify-between gap-6 px-4 py-10 sm:flex-row sm:px-6">
          <div className="flex flex-col items-center gap-2 sm:items-start">
            <Logo />
            <p className="text-sm text-muted-foreground">Chat with your documents, with citations.</p>
          </div>
          <nav aria-label="Footer">
            <ul className="flex flex-wrap justify-center gap-x-2 text-sm text-muted-foreground">
              {[
                { href: "#features", label: "Features" },
                { href: "#how", label: "How it works" },
                { href: "#faq", label: "FAQ" },
                { href: "/signup", label: "Create account" },
                { href: "/app", label: "Open app" },
              ].map((l) => (
                <li key={l.href}>
                  <a
                    href={l.href}
                    className="inline-flex min-h-11 items-center rounded-md px-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {l.label}
                  </a>
                </li>
              ))}
            </ul>
          </nav>
        </div>
        <p className="border-t py-5 text-center text-xs text-muted-foreground">
          © {new Date().getFullYear()} Docent
        </p>
      </footer>
    </>
  );
}
