// Serve a contract text exactly as gannet-core wrote it.
export const text = (body: string, status = 200) =>
	new Response(body, { status, headers: { 'content-type': 'application/json' } });

// An error the simulated core writes itself, in the contract's ErrorBody shape.
export const refusal = (status: number, code: string, message: string) => text(JSON.stringify({ code, message }), status);
