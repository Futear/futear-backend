import test from 'node:test';
import assert from 'node:assert/strict';

import express from 'express';

import { createEmergencyRateLimiter } from '../src/middleware/rateLimit.js';

/* =========================================
   HELPERS UNITARIOS (mock req/res, estilo coachSearch)
========================================= */

function mockReq({ method = 'GET', path = '/api/game-contents/batch', ip = '203.0.113.10', headers = {}, socketRemote = '10.0.0.5' } = {}) {
	return {
		method,
		path,
		ip,
		headers,
		socket: { remoteAddress: socketRemote },
	};
}

function mockRes() {
	const res = {
		statusCode: 0,
		headers: {},
		body: undefined,
		set(name, value) {
			res.headers[name] = value;
		},
		status(code) {
			res.statusCode = code;
			return res;
		},
		json(payload) {
			res.body = payload;
			return res;
		},
	};

	return res;
}

async function run(limiter, req) {
	const res = mockRes();
	let nextCalled = false;

	await limiter(req, res, () => {
		nextCalled = true;
	});

	return { res, nextCalled };
}

/* =========================================
   APP MINIATURA REAL (Express, sin MongoDB)
   Simula la config de producción: trust proxy 1.
   Las IPs llegan via X-Forwarded-For, como Railway.
   Sin XFF: req.ip = socket loopback (caso pre-warm).
========================================= */

function buildApp(limiter) {
	const app = express();

	app.set('trust proxy', 1);

	app.use(limiter);

	app.get('/api/game-contents/batch', (req, res) => res.json({ ok: 'batch' }));
	app.get('/api/datasets/:name', (req, res) => res.json({ ok: 'dataset' }));
	app.get('/api/players/search', (req, res) => res.json({ ok: 'players' }));
	app.get('/api/coaches/search', (req, res) => res.json({ ok: 'coaches' }));

	app.use((req, res) => res.status(200).json({ ok: 'other' }));

	return app;
}

async function withServer(app, fn) {
	const server = app.listen(0);

	await new Promise((resolve) => server.once('listening', resolve));

	try {
		return await fn(server.address().port);
	} finally {
		await new Promise((resolve) => server.close(resolve));
	}
}

function get(port, path, { ip, method = 'GET' } = {}) {
	const headers = {};

	if (ip) {
		headers['x-forwarded-for'] = ip;
	}

	return fetch(`http://127.0.0.1:${port}${path}`, { method, headers });
}

/* Reloj falso inyectable. */
const BASE_TIME = 1700000000000;

function createFakeClock() {
	let currentTime = BASE_TIME;

	return {
		now: () => currentTime,
		advance: (ms) => {
			currentTime += ms;
		},
	};
}

/* =========================================
   1. MODO OFF: SIN EFECTOS
========================================= */

test('modo off: nunca bloquea ni consume memoria', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'off',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		for (let i = 0; i < 5; i += 1) {
			const res = await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' });

			assert.equal(res.status, 200);
		}

		assert.equal(limiter.stats().entries, 0);
		assert.equal(limiter.stats().exceededEvents, 0);
	});
});

test('modo inválido se trata como off (default seguro)', async () => {
	const limiter = createEmergencyRateLimiter({
		mode: 'yolo',
		limits: { content: 1, datasets: 1, search: 1 },
	});

	assert.equal(limiter.stats().mode, 'off');

	const { res, nextCalled } = await run(
		limiter,
		mockReq({ path: '/api/game-contents/batch' }),
	);

	assert.equal(res.statusCode, 0);
	assert.equal(nextCalled, true);
	assert.equal(limiter.stats().entries, 0);
});

/* =========================================
   2. MODO OBSERVE: CUENTA SIN BLOQUEAR
========================================= */

test('modo observe: registra excesos agregados sin bloquear y sin IPs en el log', async () => {
	const clock = createFakeClock();

	const logs = [];

	const limiter = createEmergencyRateLimiter({
		mode: 'observe',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
		now: clock.now,
		log: (message) => logs.push(message),
	});

	await withServer(buildApp(limiter), async (port) => {
		for (let i = 0; i < 3; i += 1) {
			const res = await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' });

			assert.equal(res.status, 200);
		}
	});

	assert.equal(limiter.stats().exceededEvents, 2);

	// Evento agregado: grupo y ventana, SIN IP ni query.
	assert.equal(logs.length, 2);
	assert.match(logs[0], /RATE-LIMIT observe/);
	assert.match(logs[0], /grupo=content/);
	assert.equal(logs[0].includes('203.0.113.10'), false);
});

/* =========================================
   3. MODO ENFORCE: 429 Y REINICIO DE VENTANA
========================================= */

test('modo enforce: 429 con Retry-After, no-store y JSON; ventana se reinicia', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 2, datasets: 1, search: 1 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 200);
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 200);

		const blocked = await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' });

		assert.equal(blocked.status, 429);
		assert.equal(blocked.headers.get('retry-after'), '60');
		assert.equal(blocked.headers.get('cache-control'), 'no-store');
		assert.match(blocked.headers.get('content-type') || '', /application\/json/);

		const body = await blocked.json();

		assert.deepEqual(body, {
			error: 'rate_limited',
			message: 'Demasiadas solicitudes',
		});

		// Reinicio de ventana: nueva ventana -> presupuesto fresco.
		clock.advance(61000);

		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 200);
	});
});

/* =========================================
   4. GRUPOS INDEPENDIENTES
========================================= */

test('los límites son independientes por grupo de endpoints', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 5, search: 5 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 200);

		// content agotado...
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 429);

		// ...pero datasets sigue con su propio presupuesto.
		for (const name of ['clubs', 'competitions', 'nationalTeams']) {
			assert.equal((await get(port, `/api/datasets/${name}`, { ip: '203.0.113.10' })).status, 200);
		}

		assert.deepEqual(limiter.stats().entries >= 2, true);
	});
});

/* =========================================
   5. PRESUPUESTO COMPARTIDO PLAYERS/COACHES
========================================= */

test('search: presupuesto compartido entre players y coaches', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 2 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		assert.equal((await get(port, '/api/players/search', { ip: '203.0.113.10' })).status, 200);
		assert.equal((await get(port, '/api/coaches/search', { ip: '203.0.113.10' })).status, 200);

		// La tercera búsqueda (de cualquier tipo) agota el compartido.
		assert.equal((await get(port, '/api/players/search', { ip: '203.0.113.10' })).status, 429);
		assert.equal((await get(port, '/api/coaches/search', { ip: '203.0.113.10' })).status, 429);
	});
});

/* =========================================
   6. IPS DIFERENTES
========================================= */

test('las IP distintas tienen presupuestos independientes', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 200);
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 429);

		assert.equal((await get(port, '/api/game-contents/batch', { ip: '198.51.100.7' })).status, 200);
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '192.0.2.99' })).status, 200);
	});
});

/* =========================================
   7. OPTIONS Y RUTAS NO PROTEGIDAS
========================================= */

test('OPTIONS y rutas no protegidas no consumen presupuesto', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		// OPTIONS al batch: pasa por el limiter sin contar.
		const options = await get(port, '/api/game-contents/batch', { ip: '203.0.113.10', method: 'OPTIONS' });

		assert.equal(options.status, 200);
		assert.equal(limiter.stats().entries, 0);

		// GET a ruta no protegida.
		assert.equal((await get(port, '/api/rankings', { ip: '203.0.113.10' })).status, 200);
		assert.equal((await get(port, '/', { ip: '203.0.113.10' })).status, 200);
		assert.equal(limiter.stats().entries, 0);

		// POST al batch: no es GET, no cuenta (cae al fallback).
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10', method: 'POST' })).status, 200);
		assert.equal(limiter.stats().entries, 0);

		// El presupuesto completo sigue disponible para el batch.
		assert.equal((await get(port, '/api/game-contents/batch', { ip: '203.0.113.10' })).status, 200);
		assert.equal(limiter.stats().entries, 1);
	});
});

/* =========================================
   8. PRE-WARM Y LOOPBACK EXENTOS
========================================= */

test('pre-warm por loopback queda exento (sin XFF, doble condicion loopback)', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
		now: clock.now,
	});

	await withServer(buildApp(limiter), async (port) => {
		// Sin XFF: req.ip = socket = 127.0.0.1 -> interna.
		for (let i = 0; i < 5; i += 1) {
			const res = await get(port, '/api/game-contents/batch');

			assert.equal(res.status, 200);
		}

		assert.equal(limiter.stats().entries, 0);
		assert.equal(limiter.stats().exceededEvents, 0);
	});
});

/* =========================================
   9. HEADERS FALSIFICADOS (unitario, sin servidor real)
========================================= */

test('X-Forwarded-For falsificado con ip loopback NO exime (socket no es loopback)', async () => {
	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
	});

	// req.ip=127.0.0.1 via XFF falsificado, pero el socket TCP
	// es el proxy de Railway (10.0.0.5): NO es interno -> cuenta.
	const spoof = mockReq({
		ip: '127.0.0.1',
		headers: { 'x-forwarded-for': '127.0.0.1' },
		socketRemote: '10.0.0.5',
	});

	const first = await run(limiter, spoof);

	assert.equal(first.nextCalled, true);
	assert.equal(limiter.stats().entries, 1);

	const second = await run(limiter, spoof);

	assert.equal(second.res.statusCode, 429);
	assert.equal(second.res.headers['Retry-After'], '60');
	assert.equal(second.res.headers['Cache-Control'], 'no-store');
	assert.deepEqual(second.res.body, {
		error: 'rate_limited',
		message: 'Demasiadas solicitudes',
	});
});

test('CF-Connecting-IP y X-Real-IP del cliente NO se leen como identidad', async () => {
	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
	});

	// Distintos headers falsificados: todos caen en el MISMO
	// req.ip (el unico confiable segun trust proxy).
	const headers1 = { 'cf-connecting-ip': '8.8.8.8' };
	const headers2 = { 'x-real-ip': '9.9.9.9' };

	const first = await run(limiter, mockReq({ headers: headers1 }));
	const second = await run(limiter, mockReq({ headers: headers2 }));

	assert.equal(first.nextCalled, true);
	assert.equal(second.res.statusCode, 429);
});

/* =========================================
   10. SIN req.ip: FAIL-OPEN
========================================= */

test('sin req.ip no se limita ni se comparte clave vacia', async () => {
	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 1, datasets: 1, search: 1 },
		windowMs: 60000,
	});

	for (let i = 0; i < 5; i += 1) {
		/* null: identidad ausente real (undefined activaria el
		   default del destructuring del mock). */
		const { nextCalled } = await run(limiter, mockReq({ ip: null }));

		assert.equal(nextCalled, true);
	}

	assert.equal(limiter.stats().entries, 0);
});

/* =========================================
   11. LIMPIEZA Y LIMITE DE MEMORIA
========================================= */

test('la limpieza elimina ventanas vencidas y el cap duro evita RAM ilimitada', async () => {
	const clock = createFakeClock();

	const limiter = createEmergencyRateLimiter({
		mode: 'enforce',
		limits: { content: 999, datasets: 999, search: 999 },
		windowMs: 60000,
		now: clock.now,
		maxEntries: 3,
	});

	// Llena el cap con 3 IPs.
	for (const ip of ['203.0.113.1', '203.0.113.2', '203.0.113.3']) {
		await run(limiter, mockReq({ ip }));
	}

	assert.equal(limiter.stats().entries, 3);

	// Cuarta IP con el map lleno: fail-open (200 para la app),
	// NO se agrega entrada -> RAM no crece.
	const { res, nextCalled } = await run(limiter, mockReq({ ip: '203.0.113.4' }));

	assert.equal(nextCalled, true);
	assert.equal(res.statusCode, 0);
	assert.equal(limiter.stats().entries, 3);

	// Avanza la ventana: prune libera y vuelve a trackear.
	clock.advance(61000);

	await run(limiter, mockReq({ ip: '203.0.113.4' }));

	assert.equal(limiter.stats().entries, 1);
});

/* =========================================
   12. DEFAULT POR ENV (RATE_LIMIT_MODE)
========================================= */

test('sin mode explicito, la fabrica lee RATE_LIMIT_MODE del env', async () => {
	const originalMode = process.env.RATE_LIMIT_MODE;

	process.env.RATE_LIMIT_MODE = 'enforce';

	try {
		const limiter = createEmergencyRateLimiter({
			limits: { content: 1, datasets: 1, search: 1 },
			windowMs: 60000,
		});

		assert.equal(limiter.stats().mode, 'enforce');

		const first = await run(limiter, mockReq({ path: '/api/game-contents/batch' }));
		const second = await run(limiter, mockReq({ path: '/api/game-contents/batch' }));

		assert.equal(first.nextCalled, true);
		assert.equal(second.res.statusCode, 429);
	} finally {
		if (originalMode === undefined) {
			delete process.env.RATE_LIMIT_MODE;
		} else {
			process.env.RATE_LIMIT_MODE = originalMode;
		}
	}

	// Y default real: sin env -> off.
	const limiter = createEmergencyRateLimiter({
		limits: { content: 1, datasets: 1, search: 1 },
	});

	assert.equal(limiter.stats().mode, 'off');
});
