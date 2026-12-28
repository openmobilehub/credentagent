// The permission card's data (spec 015 FR-8, FR-12): what a tool result carries, shared by the server
// half (which builds it) and the card page (which renders it). A leaf — plain types and constants.

export const PERMISSION_KIND = "credentagent.permission";
export const NOTICE_KIND = "credentagent.notice";
/** Where the QR of the approval link rides: the result's `_meta`, so it costs the model no context. */
export const QR_META_KEY = "credentagent/qr";

export interface PermissionProduct {
  id?: string;
  name: string;
  price?: number;
  currency?: string;
}

/** What a server passes to `cards.permission()`. */
export interface PermissionInput {
  /** The store that issued the permission. `id` is yours (a key into your list of stores). */
  store: { id: string; name?: string; url?: string; merchantId?: string };
  /** The store's id for the grant the person is asked to approve. */
  grantId: string;
  /** The store's approval link: shown, and turned into a QR, only if it is a safe web address. */
  approveUrl: string;
  products: PermissionProduct[];
  /** In major units of `currency`. */
  limits: { perSpend: number; budget: number; currency: string };
  /** One sentence for the person: why this permission. */
  why?: string;
  /** The store's claim about how it checks the person — say it out loud, never default it. */
  trustLevel: string;
}

export interface PermissionCardData extends Omit<PermissionInput, "grantId" | "approveUrl" | "trustLevel"> {
  kind: typeof PERMISSION_KIND;
  /** The agent's handle for this permission: what the wait and status tools take. */
  trackingId: string;
  /** Absent when the store's link is not a safe web address. */
  approveUrl?: string;
  trustLevel?: string;
}
