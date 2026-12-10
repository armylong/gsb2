// Typed markup for the isolated rendering surface. The pages themselves
// (preview-safe.html / preview-unsafe.html) are static and carry no tenant
// data; the parent fills their #surface element. They are sandboxed without
// allow-scripts, so tenant CSS can never execute code in them.

export const SURFACE_CLASS = {
  safe: 'skin-surface',
  unsafe: 'site',
} as const;
