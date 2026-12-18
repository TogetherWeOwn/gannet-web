// Serve a contract text exactly as gannet-core wrote it.
export const text = (body: string, status = 200) =>
	new Response(body, { status, headers: { 'content-type': 'application/json' } });
