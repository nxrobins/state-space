import type { GeometryKernel3D } from './geometry-kernel.js';

const kinds = ['fit', 'support', 'raycast', 'sweep', 'exposure'] as const;
type Kind = (typeof kinds)[number];
type Domain = string | null;
type View = GeometryKernel3D<unknown>;
export type Request = {
  [K in Kind]: { kind: K; domain?: Domain; request: Parameters<View[K]>[0] };
}[Kind];
export type Result<V extends View> = {
  [K in Kind]: { kind: K; domain: Domain; value: ReturnType<V[K]> };
}[Kind];

export function isKind(value: unknown): value is Kind {
  return kinds.includes(value as Kind);
}

function query(view: View, q: Request): ReturnType<View[Kind]> {
  switch (q.kind) {
    case 'fit':
      return view.fit(q.request);
    case 'support':
      return view.support(q.request);
    case 'raycast':
      return view.raycast(q.request);
    case 'sweep':
      return view.sweep(q.request);
    case 'exposure':
      return view.exposure(q.request);
  }
}

export function batch<V extends View>(getView: (id: Domain) => V) {
  const views = new Map<Domain, V>();
  function execute(q: Request): Result<V> {
    const domain = q.domain ?? null;
    let view = views.get(domain);
    if (!view) {
      view = getView(domain);
      views.set(domain, view);
    }
    const value = query(view, q);
    return { kind: q.kind, domain, value } as Result<V>;
  }
  return { execute, clear: () => views.clear() };
}
