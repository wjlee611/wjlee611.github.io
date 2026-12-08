/// <reference types="astro/client" />

// Fields shared between the inline scene-hold script in BaseLayout.astro and
// src/scripts/scene.ts (cross-document view-transition handoff).
interface Window {
  /** True once the scene canvas has painted its first frame of this page. */
  __sceneDrawn?: boolean;
  /** No-op animation keeping the old scene snapshot visible until drawn. */
  __sceneHold?: Animation;
  /** View-transition debug timings; only created when `localStorage.vtdebug`
   * is set (see BaseLayout.astro and scene.ts). */
  __vtlog?: {
    path: string;
    vt: boolean;
    readyAt: number | null;
    holdCreated: boolean;
    firstDrawAt: number | null;
    holdFinishedAt: number | null;
    handoff: boolean;
    prerendered: boolean;
  };
}

// `document.prerendering` (Speculation Rules) is not in TypeScript's DOM lib
// yet; scene.ts only needs the boolean check.
interface Document {
  readonly prerendering?: boolean;
}