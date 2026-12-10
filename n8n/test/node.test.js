// The node against a fake n8n context: the request it sends for each operation, the retry-safe idempotency key
// and how a Perbene error reaches the workflow. Run after `n8n-node build` (npm test does both).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { Perbene, VERSION } = require('../dist/nodes/Perbene/Perbene.node.js');

function context(
	params,
	{
		answer = { statusCode: 200, body: { ok: true } },
		keyed = false,
		continueOnFail = false,
		executionId = '42',
	} = {},
) {
	const sent = [];
	const reply = async (options) => {
		sent.push(options);
		return typeof answer === 'function' ? answer(options) : answer;
	};
	const items = Array.isArray(params) ? params : [params];
	return {
		sent,
		getInputData: () => items.map(() => ({ json: {} })),
		getNodeParameter: (name, i, fallback) => (name in items[i] ? items[i][name] : fallback),
		getNode: () => ({
			id: 'node-1',
			name: 'Perbene',
			type: 'perbene',
			typeVersion: 1,
			credentials: keyed ? { perbeneApi: { id: '1' } } : undefined,
		}),
		getExecutionId: () => executionId,
		continueOnFail: () => continueOnFail,
		helpers: {
			httpRequest: reply,
			httpRequestWithAuthentication: (_name, options) => reply(options),
		},
	};
}

const run = (ctx) => new Perbene().execute.call(ctx);

test('find sends a GET with the query and the counted User-Agent', async () => {
	const ctx = context({
		operation: 'find',
		address: 'Toronto',
		additionalFields: { sort: 'soonest' },
	});
	const [[out]] = await run(ctx);
	assert.deepEqual(out.json, { ok: true });
	const [req] = ctx.sent;
	assert.equal(req.method, 'GET');
	assert.equal(req.url, 'https://api.perbene.ai/directory/v1/businesses');
	assert.deepEqual(req.qs, { address: 'Toronto', sort: 'soonest' });
	assert.equal(req.headers['User-Agent'], `n8n-nodes-perbene/${VERSION}`);
});

test('test mode and the slug go in the URL; empty optional fields are left out', async () => {
	const ctx = context({
		operation: 'getTimes',
		testMode: true,
		slug: 'sandbox hair',
		serviceId: 'cut',
		additionalFields: { day: '' },
	});
	await run(ctx);
	assert.equal(
		ctx.sent[0].url,
		'https://api.perbene.ai/directory/v1/test/businesses/sandbox%20hair/times',
	);
	assert.deepEqual(ctx.sent[0].qs, { service_id: 'cut' });
});

const booking = {
	operation: 'book',
	slug: 'acme',
	serviceId: 's1',
	start: '2026-12-12T09:00:00-05:00',
	name: 'Ana',
	phone: '+14165550100',
	additionalFields: { fromRank: 2 },
};

test('a booking carries a key that is the same on a retry of the run and new for other details', async () => {
	const keyOf = async (params, executionId = '42') => {
		const ctx = context(params, { executionId });
		await run(ctx);
		return ctx.sent[0].body.idempotency_key;
	};
	const first = await keyOf(booking);
	assert.match(first, /^n8n-[0-9a-f]{40}$/);
	assert.equal(await keyOf(booking), first);
	assert.notEqual(await keyOf({ ...booking, phone: '+14165550101' }), first);
	assert.notEqual(await keyOf(booking, '43'), first);
	const ctx = context({
		...booking,
		additionalFields: { fromRank: 2, idempotencyKey: 'mine-0001' },
	});
	await run(ctx);
	assert.equal(ctx.sent[0].body.idempotency_key, 'mine-0001');
	assert.equal(ctx.sent[0].body.from_rank, 2);
	assert.equal(ctx.sent[0].body.slug, undefined);
});

test('an order sends its items, delivery and buyer as the server names them', async () => {
	const ctx = context({
		operation: 'place',
		slug: 'bakery',
		contact: 'ana@example.com',
		expectedTotalMinor: 2204,
		items: { item: [{ title: 'Croissant', quantity: 2, variant: '' }] },
		additionalFields: { deliveryMode: 'pickup', buyerTaxId: 'GST1', note: 'warm' },
	});
	await run(ctx);
	const { body, method, url } = ctx.sent[0];
	assert.equal(method, 'POST');
	assert.equal(url, 'https://api.perbene.ai/directory/v1/businesses/bakery/orders');
	assert.deepEqual(body.items, [{ title: 'Croissant', quantity: 2 }]);
	assert.deepEqual(body.delivery, { mode: 'pickup' });
	assert.deepEqual(body.buyer, { tax_id: 'GST1' });
	assert.equal(body.expected_total_minor, 2204);
	assert.equal(body.note, 'warm');
});

test('a key is used only when the credential is set', async () => {
	let used = null;
	const ctx = context({ operation: 'get', slug: 'acme' }, { keyed: true });
	ctx.helpers.httpRequestWithAuthentication = async (name) => {
		used = name;
		return { statusCode: 200, body: {} };
	};
	await run(ctx);
	assert.equal(used, 'perbeneApi');
});

test('a Perbene error stops the run with its code, or becomes an item with Continue On Fail', async () => {
	const answer = {
		statusCode: 500,
		body: { error: { code: 'maybe_done', message: 'That failed partway.' } },
	};
	await assert.rejects(run(context(booking, { answer })), (err) => {
		assert.match(err.message, /That failed partway\. Run it again with Idempotency Key n8n-/);
		assert.equal(err.code, 'maybe_done');
		return true;
	});
	const [[out]] = await run(context(booking, { answer, continueOnFail: true }));
	assert.equal(out.json.code, 'maybe_done');
});
