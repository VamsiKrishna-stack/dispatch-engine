# Dispatch Engine

Dispatch Engine is a TypeScript/Express backend for delivery order lifecycle, rider dispatch, live tracking, payments, and grounded customer support.

- Detailed component and request-flow diagrams: [ARCHITECTURE.md](./ARCHITECTURE.md)
- Backend source and Prisma schema: [`backend/`](./backend)

## Project structure

```text
dispatch-engine/
├── README.md
├── ARCHITECTURE.md
└── backend/
    ├── prisma/
    │   ├── migrations/       # PostgreSQL schema history
    │   └── schema.prisma      # Order, rider, offer, and payment-event models
    └── src/
        ├── app.ts             # Express middleware and route mounting
        ├── server.ts          # HTTP listener and background worker startup
        ├── routers/           # Endpoint registration
        ├── controllers/       # HTTP request/response handlers
        ├── schemas/           # Zod request validation
        ├── middleware/        # JWT auth, role checks, validation, errors
        ├── services/          # Auth, lifecycle, dispatch, and support logic
        ├── lib/               # Prisma, Redis, location, and payment utilities
        └── types/             # Shared auth and role types
```

## Requirements

- Node.js 24+ and npm
- PostgreSQL, with a database URL available to Prisma
- Redis 7+ (GEO commands, transactions, TTLs, and Pub/Sub are used)
- Grafana k6 (only needed to run the load simulator)
- Optional: a Gemini API key for support-question intent classification

The repository does not currently include a Dockerfile or Compose file. If running the backend in Docker, put the backend and Redis on the same Docker network and set `REDIS_URL` to the Redis service/container hostname. When running the backend on the host, use a host-reachable Redis URL such as `redis://localhost:6379`. The checked-in `.env.example` uses the Docker-network hostname `redis`.

## Configure and run

```bash
cd backend
npm ci
cp .env.example .env
```

Edit `.env` and set at least:

| Variable | Required | Purpose |
|---|---:|---|
| `DATABASE_URL` | Yes | PostgreSQL connection for Prisma |
| `REDIS_URL` | Yes for dispatch/tracking | Redis connection URL |
| `JWT_SECRET` | Yes | At least 32 characters; signs and verifies access tokens |
| `PAYMENT_WEBHOOK_SECRET` | Yes for payment webhooks | HMAC secret shared with the payment provider |
| `PORT` | No | HTTP port; defaults to `3000` |
| `JWT_EXPIRES_IN` | No | JWT lifetime; defaults to `1h` |
| `ADMIN_REGISTRATION_KEY` | For admin registration | Required secret for registering an admin |
| `MOCK_PAYMENTS_ENABLED` | No | Set `true` only in development/testing to expose the mock payment route |
| `EVAL_ENABLED` | No | Set `true` only when evaluation actor creation is needed |
| `DISPATCH_RADIUS_KM` | No | Rider search radius; defaults to `15` |
| `SUPPORT_LLM_API_KEY` | No | Gemini key for intent classification; leave unset to use deterministic classification |
| `SUPPORT_LLM_MODEL` | No | Defaults to `gemini-2.5-flash` |
| `SUPPORT_LLM_BASE_URL` | No | Defaults to Gemini's OpenAI-compatible Chat Completions endpoint |

Keep real credentials in `.env`, a container secret, or your deployment's secret manager—never commit them. `.env` is ignored by Git.

Generate Prisma Client, apply the migrations, and start the API:

```bash
npm run db:generate
npm run db:migrate       # Development: create/apply migrations
npm exec tsx -- src/server.ts
```

For an already-versioned deployment, use `npm run db:migrate:deploy` instead of `db:migrate`. The API listens on `http://localhost:3000` by default. Startup also launches rider-location cleanup and dispatch background workers. Redis-dependent workers need `REDIS_URL`.

### k6 load simulator

The script at `backend/load-tests/k6/dispatch-simulator.js` seeds 100 evaluation riders, one restaurant, and 200 customers. It drives exactly 200 order flows (create, mock pay, accept, mark READY) while 100 rider VUs continuously update their locations and poll/accept dispatch offers. The simulator creates persistent database orders and rider records; use a disposable test database and Redis instance.

Before running, start the API with `EVAL_ENABLED=true`, `MOCK_PAYMENTS_ENABLED=true`, and working PostgreSQL/Redis configuration. Install [Grafana k6](https://grafana.com/docs/k6/latest/set-up/install-k6/) on the machine that can reach the API, then run from `backend/`:

```bash
BASE_URL=http://localhost:3000 npm run load:k6
```

By default, the 100 rider VUs move for five minutes. Configure the target and test behavior with:

| Variable | Default | Purpose |
|---|---:|---|
| `BASE_URL` | `http://localhost:3000` | API origin |
| `K6_DURATION` | `5m` | Rider movement scenario duration |
| `ORDER_SETUP_TIMEOUT` | `10m` | Maximum order creation scenario duration |
| `K6_SETUP_TIMEOUT` | `5m` | Maximum setup/actor seeding time |
| `NEAR_LAT`, `NEAR_LNG` | San Francisco coordinates | Rider/order simulation center |
| `RIDER_CAPACITY` | `2` | Capacity assigned to test riders |
| `ORDER_FLOW_P95_MS` | `5000` | Order create/pay/accept/ready p95 guardrail |
| `RIDER_PING_P95_MS` | `1000` | Location ping p95 guardrail |
| `RIDER_OFFERS_P95_MS` | `1000` | Offer poll p95 guardrail |
| `RIDER_ACCEPT_P95_MS` | `1500` | Offer acceptance p95 guardrail |

k6 prints measured `http_req_duration` and custom flow/ping/offer/accept latency distributions (median/p50, p90, p95), request failure rate, and threshold results. The thresholds are initial load-test guardrails, not production SLOs. No load run has been executed against a live backend yet; see [latency notes](./ARCHITECTURE.md#latency-model).

## API endpoints

All paths are relative to the API origin. Protected endpoints require `Authorization: Bearer <JWT>`.

| Method and path | Auth / gate | Purpose |
|---|---|---|
| `GET /api/health` | Public | Health response |
| `POST /api/auth/register` | Public | Register customer, restaurant, rider, or admin |
| `POST /api/auth/login` | Public | Issue JWT |
| `GET /api/auth/me` | JWT | Return authenticated identity |
| `POST /api/orders` | Public; requires `Idempotency-Key` | Create/replay an order |
| `GET /api/orders/:id` | JWT; order participant/admin | Fetch order details |
| `GET /api/orders/:id/track` | JWT; order participant/admin | Subscribe to tracking events via SSE |
| `POST /api/orders/:id/status` | JWT; order participant/admin; role and transition checks | Advance or cancel order |
| `POST /api/payments/webhook` | Signed webhook | Verify and process payment success events idempotently |
| `POST /api/payments/mock/:orderId` | JWT; order customer/admin; `MOCK_PAYMENTS_ENABLED=true` | Simulate payment and send a signed webhook |
| `POST /api/riders/:id/location` | Rider/admin JWT | Update rider location and tracking ETA |
| `GET /api/riders/:id/offers` | Public | List live pending offers |
| `POST /api/riders/:id/offers/:offerId/accept` | Rider/admin JWT | Accept an eligible offer |
| `GET /api/riders/:id` | Public; stub | Route exists, but its controller is not implemented |
| `POST /api/eval/actors` | `EVAL_ENABLED=true` | Create evaluation riders/restaurants/customers and tokens |
| `POST /api/support/ask` | JWT; order participant/admin | Get a DB/Redis-grounded order support response |

`POST /api/support/ask` accepts `{"order_id":"<uuid>","question":"Where is my order?"}`. `order_id` may be omitted to get an explicit prompt to provide it. Responses include `answer`, the deterministic `delay_reason`, and structured order/dispatch/rider tool results. The support intent classifier never supplies order facts; if Gemini is unavailable, the endpoint uses deterministic question classification and returns the same grounded summary.

Order statuses follow `PLACED → ACCEPTED → READY → PICKED_UP → DELIVERED`; `PLACED`, `ACCEPTED`, and `READY` can be canceled as `CANCELED`. Order acceptance requires successful payment. Ready paid orders are offered to nearby online riders, one offer at a time, with 30-second offer expiry and capacity checks.

## Tests and checks

Run from `backend/`:

```bash
npm test
npx tsc --noEmit
```

Latest recorded local run: **12 tests passed, 0 failed**; TypeScript check passed. Tests cover order transition rules, dispatch coordinate parsing, delay classification, support intent fallback, and payment signature validation. There are no database/Redis end-to-end tests in the current suite.

## Latency and observability

No latency benchmark or production p50/p95/p99 measurements have been run; the project does not currently publish request histograms. Do not treat the values below as measured service-level objectives.

- **API response latency** includes JWT verification, PostgreSQL queries, and any Redis calls on that request.
- **Support latency** includes order/dispatch/rider reads. When configured, Gemini is used only for intent classification and has a 4-second request timeout; missing, rate-limited, or unavailable Gemini falls back to deterministic classification.
- **Dispatch latency** includes up to one worker interval (2 seconds) before the next sweep, plus Redis GEO and PostgreSQL work. Offers remain pending for 30 seconds before expiry/rotation.
- **Location freshness** is bounded by rider ping cadence and the 60-second online TTL. SSE delivery adds network and subscriber latency after location/status events are published.

For meaningful latency reporting, measure request duration and dependency spans separately; report p50/p95/p99 under representative concurrent load and include Redis/PostgreSQL connection behavior.
