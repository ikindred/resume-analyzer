/**
 * Server pages read the database directly. A failed read must show a readable message instead of a
 * crashed page, so loaders are wrapped here. Call `notFound()` OUTSIDE the loader: it works by
 * throwing, and a wrapper that catches everything would swallow it.
 */
export type PageData<T> = { ok: true; data: T } | { ok: false; error: string };

export const PAGE_LOAD_ERROR =
  "We couldn't load this page. Check that the database is reachable and that `npm run migrate` has been run.";

export async function loadPageData<T>(label: string, load: () => Promise<T>): Promise<PageData<T>> {
  try {
    return { ok: true, data: await load() };
  } catch (err) {
    console.error(`[page][${label}]`, err);
    return { ok: false, error: PAGE_LOAD_ERROR };
  }
}
