// Where a request's receipts live. A URL path resolves "." and ".." away, so those two keys travel as a query
// parameter, as gannet-core serves them at GET /v1/receipts?request=. Every other key is one path segment, encoded
// once. Keys are never trimmed, renamed or rewritten.
const DOTS: ReadonlySet<string> = new Set(['.', '..']);

export const isDotKey = (request: string): boolean => DOTS.has(request);

const at = (base: string, request: string) =>
	isDotKey(request) ? `${base}?request=${encodeURIComponent(request)}` : `${base}/${encodeURIComponent(request)}`;

// Kit consumes these suffixes before route matching. Escape one underscore in the encoded
// segment so Kit still decodes the original ID. Nested navigation URLs stay untouched.
export const receiptDocumentPath = (path: string): string =>
	path.replace(/^(\/receipts\/(?:[^/]*\.html)?)__(data\.json|route\.js)$/, '$1%5F_$2');

export const receiptHref = (request: string): string => receiptDocumentPath(at('/receipts', request));
export const apiReceiptsPath = (request: string): string => at('/v1/receipts', request);
export const simReceiptsPath = (request: string): string => at('/sim/v1/receipts', request);
