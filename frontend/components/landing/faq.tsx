"use client";

import { ChevronDown } from "lucide-react";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";

const ITEMS = [
  {
    q: "Who can use Docent, and what does it cost?",
    a: "Anyone: accounts are free, and you can create one yourself in under a minute. Each account gets its own private library, and nobody else sees your documents or chats unless you share a library with them.",
  },
  {
    q: "Which file formats can I upload?",
    a: "PDF, Word (DOCX), PowerPoint (PPTX), HTML and Markdown. Docent keeps track of headings and pages, so citations point to the place a passage came from.",
  },
  {
    q: "What happens to my documents?",
    a: "They are parsed, split into passages and indexed for search, and that is all they are used for. You can delete a document at any time; its passages are removed from the index with it.",
  },
  {
    q: "Are there limits?",
    a: "Yes, there are per-user quotas: each account has limits on uploads, storage and questions, and requests are rate-limited so the service stays responsive for everyone. Large documents take longer to index, but you can keep asking questions while they finish.",
  },
  {
    q: "Which model writes the answers?",
    a: "A hosted large language model generates each answer, but only from passages retrieved out of your documents. The model in use is shown with every answer in the retrieval details.",
  },
  {
    q: "How do I know an answer is right?",
    a: "Every claim carries a numbered citation. Open it to read the passage it came from, with the cited sentence highlighted. If the documents don't cover a question, Docent says so instead of guessing.",
  },
];

export function Faq() {
  return (
    <div className="divide-y rounded-2xl border bg-card">
      {ITEMS.map((item) => (
        <Collapsible key={item.q} className="group">
          <h3>
            <CollapsibleTrigger className="flex min-h-14 w-full items-center justify-between gap-4 px-5 py-4 text-left font-medium transition-colors hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring sm:px-6">
              {item.q}
              <ChevronDown
                className="size-5 shrink-0 text-muted-foreground transition-transform duration-200 group-data-[state=open]:rotate-180 motion-reduce:transition-none"
                aria-hidden
              />
            </CollapsibleTrigger>
          </h3>
          <CollapsibleContent className="overflow-hidden data-[state=closed]:animate-collapsible-up data-[state=open]:animate-collapsible-down motion-reduce:animate-none">
            <p className="px-5 pb-5 leading-relaxed text-muted-foreground sm:px-6">{item.a}</p>
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  );
}
