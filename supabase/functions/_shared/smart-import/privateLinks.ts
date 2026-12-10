// Private booking links (electronic tickets, order pages) act as bearer tokens:
// whoever has the link can open the tickets and their barcodes. They may be
// read once on the user's request, but are never saved as the event's link,
// sent to third parties, or logged. Dependency-free (used by the browser too).

const EDOCUMENT_PATH = /^\/edocument\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;
const PRIVATE_PATH = /\/(?:e-?documents?|e-?tickets?|tickets?-?view|my-?tickets?|orders?|bookings?|reservations?|vouchers?|receipts?)(?:\/|$)/i;

export interface EDocumentRef {
  /** Same-origin JSON endpoint the ticket page itself loads. */
  apiUrl: URL;
}

/** `https://tickets.<venue>/edocument/<uuid>/?id=<digits>` → its document endpoint. */
export function eDocumentRef(url: URL): EDocumentRef | null {
  const m = EDOCUMENT_PATH.exec(url.pathname);
  const id = url.searchParams.get("id") ?? "";
  if (!m || !/^\d{1,32}$/.test(id)) return null;
  const apiUrl = new URL(`/api/edocument/${m[1].toLowerCase()}`, url.origin);
  apiUrl.searchParams.set("id", id);
  return { apiUrl };
}

/** True for links that look like a personal ticket / order rather than a public event page. */
export function isPrivateTicketUrl(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return false;
  }
  if (eDocumentRef(url)) return true;
  const hasToken = [...url.searchParams.keys()].length > 0 || /[0-9a-f-]{16,}/i.test(url.pathname);
  return PRIVATE_PATH.test(url.pathname) && hasToken;
}
