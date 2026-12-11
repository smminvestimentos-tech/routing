// Instant loading state for /dashboard and every section under it. The pages
// are force-dynamic and read Supabase on each open; without this file a click
// on a link showed nothing until the server had finished every query. Now the
// skeleton appears at once (it is prefetched) and the page streams in.

export default function DashboardLoading() {
  const bar = "animate-pulse rounded-md bg-black/10 dark:bg-white/10";
  return (
    <main
      className="mx-auto w-full max-w-6xl px-4 py-8 sm:px-6"
      aria-busy="true"
      aria-label="A carregar"
    >
      <div className={`${bar} mb-6 h-7 w-48`} />
      <div className="mb-6 flex gap-2">
        <div className={`${bar} h-8 w-24`} />
        <div className={`${bar} h-8 w-24`} />
        <div className={`${bar} h-8 w-24`} />
      </div>
      <div className="rounded-xl border border-black/10 bg-white/70 p-4 backdrop-blur-md dark:border-white/15 dark:bg-neutral-900/70">
        {Array.from({ length: 8 }, (_, i) => (
          <div key={i} className={`${bar} mb-3 h-5 last:mb-0`} />
        ))}
      </div>
      <p className="mt-4 text-sm text-black/50 dark:text-white/50">A carregar…</p>
    </main>
  );
}
