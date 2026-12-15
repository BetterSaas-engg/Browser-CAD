/**
 * What kinds of file the app can write, and nothing else.
 *
 * Its own module on purpose. The page needs to name a format and to check the
 * one it read out of a `<select>`; the code that *produces* each format needs
 * replicad, Manifold and the whole kernel behind it. If these three lines lived
 * next to that code, `main.ts` importing them would pull OpenCascade into the
 * page's own bundle — and the rule that the UI never imports the kernel is what
 * keeps the geometry testable without a browser.
 */
export const EXPORT_FORMATS = ["stl", "3mf", "step"] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export function isExportFormat(value: unknown): value is ExportFormat {
  return typeof value === "string" && (EXPORT_FORMATS as readonly string[]).includes(value);
}
