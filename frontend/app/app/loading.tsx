import { Skeleton } from "@/components/ui/skeleton";

/** Main-area placeholder: the sidebar lives in the layout and is already on screen. */
export default function Loading() {
  return (
    <div className="flex h-full flex-col" role="status" aria-label="Loading">
      <div className="mx-auto w-full max-w-3xl flex-1 space-y-6 px-4 py-10">
        <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
        <div className="space-y-2.5">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-11/12" />
          <Skeleton className="h-4 w-4/5" />
        </div>
      </div>
      <div className="mx-auto w-full max-w-3xl px-4 pb-6">
        <Skeleton className="h-24 w-full rounded-2xl" />
      </div>
      <span className="sr-only">Loading…</span>
    </div>
  );
}
