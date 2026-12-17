// Vite replaces import.meta.env where it transforms this package; elsewhere, in Node, it is undefined.
interface ImportMeta {
  readonly env?: { readonly SSR?: boolean };
}
