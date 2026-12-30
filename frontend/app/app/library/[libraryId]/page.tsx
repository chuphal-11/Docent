import type { Metadata } from "next";
import { Suspense } from "react";

import { LibraryView } from "@/components/workspace/library-view";

// The title is set on the client once the library is known.
export const metadata: Metadata = { title: "Library" };

export default function LibraryPage({ params }: { params: { libraryId: string } }) {
  return (
    <Suspense>
      <LibraryView libraryId={decodeURIComponent(params.libraryId)} />
    </Suspense>
  );
}
