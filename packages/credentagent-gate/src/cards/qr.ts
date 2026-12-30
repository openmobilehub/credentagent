// The approval link as a QR code the person scans with their phone (spec 015 FR-12): an SVG data URL.
// `uqr` has no dependencies and runs in Node and the browser alike.
import { renderSVG } from "uqr";

/** `undefined` for a link too long for a QR code: a store's link never makes the kit throw. */
export function qrDataUrl(text: string): string | undefined {
  try {
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(renderSVG(text, { ecc: "M", border: 1 }))}`;
  } catch {
    return undefined;
  }
}
