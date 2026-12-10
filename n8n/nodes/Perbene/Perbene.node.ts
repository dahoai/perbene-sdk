import { createHash } from 'crypto';
import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestOptions,
	INodeExecutionData,
	INodeProperties,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

export const VERSION = '0.1.1';
const LIVE_URL = 'https://api.perbene.ai/directory/v1';
const TEST_URL = 'https://api.perbene.ai/directory/v1/test';

// The directory's tools and their arguments, named as the server names them. tests/test_perbene_packages.py in
// the Perbene repo holds this table to the server's tools.
export const TOOLS: Record<string, { required: string[]; optional: string[] }> = {
	find_businesses: { required: ['address'], optional: ['type', 'sort'] },
	get_business: { required: ['slug'], optional: [] },
	ask_business: { required: ['slug', 'question'], optional: ['conversation_id'] },
	contact_business: {
		required: ['slug', 'message', 'name', 'phone'],
		optional: ['email', 'language', 'code', 'idempotency_key'],
	},
	business_times: { required: ['slug', 'service_id'], optional: ['day'] },
	book_business: {
		required: ['slug', 'service_id', 'start', 'name', 'phone'],
		optional: ['email', 'from_rank', 'idempotency_key'],
	},
	quote_order: { required: ['slug', 'items'], optional: ['delivery', 'buyer'] },
	place_order: {
		required: ['slug', 'items', 'expected_total_minor', 'contact'],
		optional: ['delivery', 'buyer', 'name', 'note', 'idempotency_key'],
	},
};

// Each operation's tool and REST route; tests/test_perbene_packages.py holds them to the server's routes.
export const ROUTES: Record<string, { tool: string; method: 'GET' | 'POST'; path: string }> = {
	find: { tool: 'find_businesses', method: 'GET', path: '/businesses' },
	get: { tool: 'get_business', method: 'GET', path: '/businesses/{slug}' },
	ask: { tool: 'ask_business', method: 'POST', path: '/businesses/{slug}/ask' },
	contact: { tool: 'contact_business', method: 'POST', path: '/businesses/{slug}/contact' },
	getTimes: { tool: 'business_times', method: 'GET', path: '/businesses/{slug}/times' },
	book: { tool: 'book_business', method: 'POST', path: '/businesses/{slug}/bookings' },
	quote: { tool: 'quote_order', method: 'POST', path: '/businesses/{slug}/quotes' },
	place: { tool: 'place_order', method: 'POST', path: '/businesses/{slug}/orders' },
};

const camel = (arg: string) => arg.replace(/_(\w)/g, (_, c: string) => c.toUpperCase());

const on = (...operation: string[]) => ({ show: { operation } });

const text = (
	displayName: string,
	name: string,
	description: string,
	operations: string[],
	extra: Partial<INodeProperties> = {},
): INodeProperties => ({
	displayName,
	name,
	type: 'string',
	required: true,
	default: '',
	description,
	displayOptions: on(...operations),
	...extra,
});

const orderItems = (operation: string): INodeProperties => ({
	displayName: 'Items',
	name: 'items',
	type: 'fixedCollection',
	required: true,
	typeOptions: { multipleValues: true },
	default: {},
	placeholder: 'Add Item',
	description: 'Products by their title from Get Business, with quantity and variant',
	displayOptions: on(operation),
	options: [
		{
			displayName: 'Item',
			name: 'item',
			values: [
				{ displayName: 'Title', name: 'title', type: 'string', default: '', required: true },
				{
					displayName: 'Quantity',
					name: 'quantity',
					type: 'number',
					default: 1,
					typeOptions: { minValue: 1 },
				},
				{ displayName: 'Variant', name: 'variant', type: 'string', default: '' },
			],
		},
	],
});

const orderOptions: INodeProperties[] = [
	{
		displayName: 'Buyer Company',
		name: 'buyerCompany',
		type: 'string',
		default: '',
		description: 'Only when the person buys for a business: its name, for the invoice',
	},
	{
		displayName: 'Buyer Tax ID',
		name: 'buyerTaxId',
		type: 'string',
		default: '',
		description:
			'Only when the person buys for a business: its tax number (VAT, GST or IFU). It can change the total.',
	},
	{
		displayName: 'Delivery Address',
		name: 'deliveryAddress',
		type: 'string',
		default: '',
	},
	{
		displayName: 'Delivery Mode',
		name: 'deliveryMode',
		type: 'options',
		default: 'ship',
		options: [
			{ name: 'Pickup', value: 'pickup' },
			{ name: 'Ship', value: 'ship' },
		],
	},
	{
		displayName: 'Delivery Zone',
		name: 'deliveryZone',
		type: 'string',
		default: '',
	},
];

const idempotencyKey: INodeProperties = {
	displayName: 'Idempotency Key',
	name: 'idempotencyKey',
	type: 'string',
	default: '',
	description:
		'A unique string for this request. Sent again with the same key, it returns the first answer instead of acting twice. Left empty, one is made from the workflow run, the item and the details, so a retry of the same run never acts twice.',
};

const email: INodeProperties = {
	displayName: 'Email',
	name: 'email',
	type: 'string',
	placeholder: 'name@email.com',
	default: '',
	description: "The person's email, optional",
};

export class Perbene implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'Perbene',
		name: 'perbene',
		icon: { light: 'file:perbene.svg', dark: 'file:perbene.dark.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Find local service businesses, ask them a question, see their free times and book them',
		defaults: { name: 'Perbene' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'perbeneApi', required: false }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Business', value: 'business' },
					{ name: 'Order', value: 'order' },
				],
				default: 'business',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['business'] } },
				options: [
					{
						name: 'Ask',
						value: 'ask',
						description: 'Ask one business a question and get its answer (about a minute at most)',
						action: 'Ask a business a question',
					},
					{
						name: 'Book',
						value: 'book',
						description:
							'Hold a service at a start time for the person. It is confirmed when they reply YES to the text it sends, or pay the deposit.',
						action: 'Book a business',
					},
					{
						name: 'Contact',
						value: 'contact',
						description:
							"Pass the person's request on to a business, once they give the code it texts them",
						action: 'Contact a business',
					},
					{
						name: 'Find',
						value: 'find',
						description: 'Find the businesses that serve an address, town or postal code',
						action: 'Find businesses',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get one business: services, prices, hours, phone and page',
						action: 'Get a business',
					},
					{
						name: 'Get Times',
						value: 'getTimes',
						description: "Get the free start times of one of a business's services",
						action: 'Get free times of a business',
					},
				],
				default: 'find',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['order'] } },
				options: [
					{
						name: 'Place',
						value: 'place',
						description:
							'Place the order the person confirmed. Nothing is charged: it returns the pay link.',
						action: 'Place an order',
					},
					{
						name: 'Quote',
						value: 'quote',
						description: "Price an order from a business's catalog: lines, delivery, tax and total",
						action: 'Quote an order',
					},
				],
				default: 'quote',
			},
			{
				displayName: 'Test Mode',
				name: 'testMode',
				type: 'boolean',
				default: false,
				description: 'Whether to use made-up sandbox businesses: nothing is sent, texted or booked',
			},
			text(
				'Address',
				'address',
				"Street address, town or postal code, e.g. 'Brampton, ON' or 'L6Y 4R2'",
				['find'],
			),
			text('Business Slug', 'slug', 'The slug Find returned', [
				'get',
				'ask',
				'contact',
				'getTimes',
				'book',
				'quote',
				'place',
			]),
			text(
				'Question',
				'question',
				"The person's question, with what they need, where and when",
				['ask'],
				{
					typeOptions: { rows: 2 },
				},
			),
			text('Message', 'message', 'What they need, where and when, in their words', ['contact'], {
				typeOptions: { rows: 2 },
			}),
			text('Service ID', 'serviceId', 'A service ID from Get', ['getTimes', 'book']),
			text('Start', 'start', 'A start exactly as Get Times returned it', ['book']),
			text('Name', 'name', "The person's name", ['contact', 'book']),
			text('Phone', 'phone', "The person's mobile number, which gets the code or the YES text", [
				'contact',
				'book',
			]),
			orderItems('quote'),
			orderItems('place'),
			{
				displayName: 'Expected Total Minor',
				name: 'expectedTotalMinor',
				type: 'number',
				required: true,
				default: 0,
				description: 'Total_minor from the quote the person confirmed',
				displayOptions: on('place'),
			},
			text(
				'Contact',
				'contact',
				"The person's phone number or email, for the receipt and the order's news",
				['place'],
			),
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('find'),
				options: [
					{
						displayName: 'Sort',
						name: 'sort',
						type: 'options',
						default: 'best',
						options: [
							{ name: 'Best (Perbene Score)', value: 'best' },
							{ name: 'Best Rated', value: 'best_rated' },
							{ name: 'Cheapest', value: 'cheapest' },
							{ name: 'Fastest Reply', value: 'fastest_reply' },
							{ name: 'Nearest', value: 'nearest' },
							{ name: 'Soonest', value: 'soonest' },
						],
					},
					{
						displayName: 'Type',
						name: 'type',
						type: 'string',
						default: '',
						description:
							'Property_management, home_services, professional_services, health_wellness, service_business, or plain words like "plumber"',
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('ask'),
				options: [
					{
						displayName: 'Conversation ID',
						name: 'conversationId',
						type: 'string',
						default: '',
						description: 'From an earlier Ask to the same business, to continue it',
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('contact'),
				options: [
					{
						displayName: 'Code',
						name: 'code',
						type: 'string',
						default: '',
						description: 'The 6-digit code the person received, on the second call',
					},
					email,
					idempotencyKey,
					{
						displayName: 'Language',
						name: 'language',
						type: 'options',
						default: 'en',
						description: "The code text's language",
						options: [
							{ name: 'English', value: 'en' },
							{ name: 'French', value: 'fr' },
							{ name: 'Spanish', value: 'es' },
						],
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('getTimes'),
				options: [
					{
						displayName: 'Day',
						name: 'day',
						type: 'string',
						default: '',
						placeholder: '2026-12-24',
						description:
							"YYYY-MM-DD in the business's time zone. Left empty: the next free times over two weeks.",
					},
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('book'),
				options: [
					email,
					{
						displayName: 'From Rank',
						name: 'fromRank',
						type: 'number',
						default: 1,
						typeOptions: { minValue: 1 },
						description:
							"The business's position in the Find list the person chose from, 1 for the first",
					},
					idempotencyKey,
				],
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('quote'),
				options: orderOptions,
			},
			{
				displayName: 'Additional Fields',
				name: 'additionalFields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: on('place'),
				options: [
					...orderOptions,
					idempotencyKey,
					{
						displayName: 'Name',
						name: 'name',
						type: 'string',
						default: '',
						description: "The person's name",
					},
					{
						displayName: 'Note',
						name: 'note',
						type: 'string',
						default: '',
						description: 'Anything they asked for with the order',
					},
				],
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		const keyed = Boolean(this.getNode().credentials?.perbeneApi);

		for (let i = 0; i < items.length; i++) {
			try {
				const operation = this.getNodeParameter('operation', i) as string;
				const route = ROUTES[operation];
				if (!route)
					throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
						itemIndex: i,
					});
				const tool = route.tool;
				const args = argumentsFor.call(this, tool, i);
				const acts = TOOLS[tool].optional.includes('idempotency_key');
				if (acts && !args.idempotency_key) {
					// The same run, node, item and details give the same key: n8n's Retry On Fail gets the first answer.
					const seed = [this.getNode().id, this.getExecutionId(), i, JSON.stringify(args)].join(
						'|',
					);
					args.idempotency_key = `n8n-${createHash('sha256').update(seed).digest('hex').slice(0, 40)}`;
				}
				const base = this.getNodeParameter('testMode', i, false) ? TEST_URL : LIVE_URL;
				const result = await callRoute.call(this, base, keyed, route, args, i);
				out.push({ json: result, pairedItem: { item: i } });
			} catch (error) {
				if (this.continueOnFail()) {
					out.push({
						json: {
							error: (error as Error).message,
							code: (error as { code?: string }).code ?? null,
						},
						pairedItem: { item: i },
					});
					continue;
				}
				if (error instanceof NodeApiError)
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject);
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}

function argumentsFor(this: IExecuteFunctions, tool: string, i: number): IDataObject {
	const { required, optional } = TOOLS[tool];
	const extra = this.getNodeParameter('additionalFields', i, {}) as IDataObject;
	const args: IDataObject = {};
	for (const arg of required) {
		if (arg === 'items') {
			const rows = (this.getNodeParameter('items', i, {}) as { item?: IDataObject[] }).item ?? [];
			args.items = rows.map((row) =>
				clean({ title: row.title, quantity: row.quantity, variant: row.variant }),
			);
		} else {
			args[arg] = this.getNodeParameter(camel(arg), i);
		}
	}
	for (const arg of optional) {
		if (arg === 'delivery') {
			const delivery = clean({ address: extra.deliveryAddress, zone: extra.deliveryZone });
			if (extra.deliveryMode || Object.keys(delivery).length) {
				args.delivery = { mode: extra.deliveryMode ?? 'ship', ...delivery };
			}
		} else if (arg === 'buyer') {
			const buyer = clean({ company: extra.buyerCompany, tax_id: extra.buyerTaxId });
			if (Object.keys(buyer).length) args.buyer = buyer;
		} else if (extra[camel(arg)] !== undefined && extra[camel(arg)] !== '') {
			args[arg] = extra[camel(arg)];
		}
	}
	return args;
}

function clean(values: IDataObject): IDataObject {
	return Object.fromEntries(
		Object.entries(values).filter(([, v]) => v !== undefined && v !== null && v !== ''),
	);
}

async function callRoute(
	this: IExecuteFunctions,
	base: string,
	keyed: boolean,
	route: { method: 'GET' | 'POST'; path: string },
	args: IDataObject,
	itemIndex: number,
): Promise<IDataObject> {
	const { slug, ...rest } = args;
	const options: IHttpRequestOptions = {
		method: route.method,
		url: base + route.path.replace('{slug}', encodeURIComponent(String(slug ?? ''))),
		json: true,
		// The exact User-Agent the directory counts packages by.
		headers: { Accept: 'application/json', 'User-Agent': `n8n-nodes-perbene/${VERSION}` },
		timeout: 90_000,
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
	};
	if (route.method === 'GET') options.qs = rest;
	else options.body = rest;
	const response = (
		keyed
			? await this.helpers.httpRequestWithAuthentication.call(this, 'perbeneApi', options)
			: await this.helpers.httpRequest(options)
	) as { statusCode: number; body: unknown };
	const body = (
		typeof response.body === 'object' && response.body ? response.body : {}
	) as IDataObject;
	if (response.statusCode < 400) return body;
	const error = (body.error ?? {}) as IDataObject;
	const code = String(error.code ?? 'http_error');
	const again =
		code === 'maybe_done' && args.idempotency_key
			? ` Run it again with Idempotency Key ${args.idempotency_key} to get its answer.`
			: '';
	const failure = new NodeApiError(this.getNode(), body as JsonObject, {
		message: String(error.message ?? `Perbene answered HTTP ${response.statusCode}.`) + again,
		description: `Perbene error code: ${code}`,
		httpCode: String(response.statusCode),
		itemIndex,
	});
	(failure as unknown as { code: string }).code = code;
	throw failure;
}
