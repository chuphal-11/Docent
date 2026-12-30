import type { Metadata } from "next";
import { Suspense } from "react";

import { DocumentView } from "@/components/workspace/document-view";

// The title is set on the client once the document loads.
export const metadata: Metadata = { title: "Document" };

export default function DocumentPage({ params }: { params: { libraryId: string; documentId: string } }) {
  return (
    <Suspense>
      <DocumentView
        libraryId={decodeURIComponent(params.libraryId)}
        id={decodeURIComponent(params.documentId)}
      />
    </Suspense>
  );
}
