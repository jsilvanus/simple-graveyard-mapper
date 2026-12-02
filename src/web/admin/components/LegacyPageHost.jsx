import { useEffect, useRef } from 'react';

/**
 * Mounts an existing imperative admin page (`page.mount(container, ctx)`)
 * inside a React-managed container, handling cleanup and AbortController.
 */
export function LegacyPageHost({ page, ctx }) {
  const hostRef = useRef(null);

  useEffect(() => {
    const el = hostRef.current;
    if (!el || !page) return undefined;
    const controller = new AbortController();
    const cleanup = page.mount(el, { ...ctx, signal: controller.signal });
    return () => {
      controller.abort();
      if (typeof cleanup === 'function') cleanup();
      el.replaceChildren();
    };
  }, [page, ctx.tenant, ctx.graveyard, ctx.lang]);

  return <div ref={hostRef} className="page" />;
}
