# Architecture

## System overview

```mermaid
flowchart LR
    C[Clients] -->|HTTP / JWT| API[Express API]
    P[Payment Provider] -->|Raw JSON + HMAC| WH[Payment Webhook]
    API --> MW[Auth / Zod / Error Middleware]
    MW --> R[Routers]
    R --> CTRL[Controllers]
    CTRL --> S[Services]
    S --> DB[(PostgreSQL<br/>Prisma)]
    S --> REDIS[(Redis)]
    REDIS --> GEO[GEO + online TTL]
    REDIS --> PUB[Tracking Pub/Sub]
    WORKER[Dispatch worker<br/>2s sweep] --> S
    CLEANUP[Location cleanup<br/>30s sweep] --> REDIS
    SSE[Order tracking SSE] <-->|subscribe| PUB
    S -->|question intent only| GEM[Optional Gemini API]
```

The backend is a single Node.js process. Express exposes HTTP routes; Prisma reads and writes PostgreSQL; Redis stores rider locations, online TTLs, cached ETAs, dispatch markers, and tracking Pub/Sub. `server.ts` starts the HTTP listener, dispatch worker, and stale-location cleanup loop.

## Source layout

| Area | Responsibility |
|---|---|
| `src/app.ts`, `src/server.ts` | Middleware/route mounting and process startup |
| `src/routers/` | HTTP methods, paths, auth, and request validation |
| `src/controllers/` | HTTP orchestration and response formats |
| `src/schemas/` | Zod request schemas |
| `src/middleware/` | JWT authentication/authorization, validation, consistent errors |
| `src/services/` | Auth, state transition, dispatch, and support behavior |
| `src/lib/` | Prisma/Redis clients, rider location helpers, payment signature helpers |
| `prisma/schema.prisma` | PostgreSQL models and enums |
| `prisma/migrations/` | Versioned database schema changes |

## Order lifecycle and dispatch

```mermaid
sequenceDiagram
    participant Restaurant
    participant API as Express API
    participant DB as PostgreSQL
    participant Worker as Dispatch worker
    participant Redis
    participant Rider

    Restaurant->>API: POST /api/orders/:id/status (READY)
    API->>DB: Verify order, paid state, role, legal transition
    API->>DB: Conditional status update
    API->>Worker: Trigger immediate dispatch attempt
    loop Every 2 seconds
        Worker->>DB: Find paid READY orders / expire old offers
        Worker->>Redis: Search online GEO riders by radius, nearest first
        Worker->>DB: Check capacity and prior offers
        Worker->>DB: Create one pending 30-second offer
    end
    Rider->>API: Accept offer
    API->>DB: Transaction + capacity lock + conditional order assignment
    API->>Redis: Publish order tracking status
```

An offer is assigned to one rider at a time. Expired and previously offered riders are excluded from later attempts. Acceptance rechecks offer expiry, order assignment, payment, and rider capacity inside a transaction. Redis locks reduce duplicate worker attempts; the database conditional assignment and transaction protect final assignment state.

Rider pings update Redis GEO coordinates, refresh a 60-second online key, persist the last ping timestamp, and publish location/status/ETA events for active assigned orders. A cleanup loop removes GEO members whose online keys expired. SSE clients subscribe to `orders:<orderId>:tracking`; they receive an initial snapshot and subsequent events.

## Payments

```mermaid
sequenceDiagram
    participant Client
    participant Mock as Mock payment route
    participant API as Payment webhook route
    participant DB as PostgreSQL

    Client->>Mock: POST /api/payments/mock/:orderId
    Mock->>Mock: Check feature flag, JWT, ownership, order amount
    Mock->>API: POST raw event + timestamped HMAC signature
    API->>API: Verify HMAC and timestamp, then validate event
    API->>DB: Check order state and amount
    API->>DB: Mark paid + insert unique webhook event in transaction
    API-->>Mock: Success / duplicate result
    Mock-->>Client: Payment result
```

The mock provider route is disabled unless `MOCK_PAYMENTS_ENABLED=true`. It sends the same signed HTTP webhook shape used by an external provider. Webhook event IDs are stored uniquely for idempotency; canceled orders and amount mismatches are rejected. Order acceptance checks the persisted `paid` state.

## Grounded support

```mermaid
sequenceDiagram
    participant Client
    participant API as Support endpoint
    participant DB as PostgreSQL tools
    participant Redis as Redis tools
    participant Gemini as Optional Gemini intent classifier

    Client->>API: POST /api/support/ask + Bearer JWT
    API->>DB: get_order(order_id)
    API->>API: Authorize order participant/admin
    API->>DB: get_dispatch_state(order_id)
    opt Rider is assigned
        API->>Redis: get_rider_telemetry(rider_id)
        API->>DB: Read assigned-order ETA references
    end
    opt Support LLM key is configured
        API->>Gemini: Classify intent only (where / delay / general)
        Gemini-->>API: Intent label
    end
    API->>API: Build answer and delay_reason from tool results
    API-->>Client: Structured answer + source facts
```

The server-side support tools are read-only: `get_order`, `get_dispatch_state`, and `get_rider_telemetry`. Gemini does not select or generate order facts. The final status, payment state, rider assignment, coordinates, ETA, and delay reason come from PostgreSQL/Redis results. Missing order IDs and unassigned riders are called out explicitly. Without an LLM key—or when intent classification is unavailable/rate-limited—the endpoint uses deterministic keyword classification and the same fact-based answer builder.

## Data model

- **Order** stores an idempotency key, JSON order payload, payment flag, lifecycle status, optional assigned rider, and timestamps.
- **Rider** stores a rider ID and capacity.
- **Offer** records the order/rider pair, offer state, expiry, and creation timestamp.
- **PaymentWebhookEvent** stores unique provider event IDs and associated orders.
- `OrderStatus`: `PLACED`, `ACCEPTED`, `READY`, `PICKED_UP`, `DELIVERED`, `CANCELED`.
- `OfferStatus`: `PENDING`, `ACCEPTED`, `EXPIRED`, `REJECTED`.

Authentication accounts currently live in an in-memory map; they are not persisted across process restarts. Order customer/restaurant ownership identifiers and dispatch coordinates are read from the JSON payload.

## Latency model

No latency SLOs or production measurements are currently available. Approximate operational components are:

| Flow | Latency components |
|---|---|
| Order/status API | JWT validation + PostgreSQL read/write + optional Redis publish |
| Dispatch after `READY` | Immediate attempt plus up to a 2-second worker sweep, Redis GEO search, capacity/offer database queries |
| Offer retry | 30-second offer window plus worker sweep and next candidate selection |
| Rider location to SSE | Ping write + ETA calculation + Redis publish/subscriber/network delivery |
| Support ask | PostgreSQL order/offer queries + Redis telemetry reads + optional Gemini intent call (4-second timeout) |

Rider online keys expire after 60 seconds; actual location freshness depends on ping frequency. Measure p50/p95/p99 API duration and dependency spans under representative load before setting latency targets.

### k6 measurements

`backend/load-tests/k6/dispatch-simulator.js` records standard `http_req_duration` plus custom `order_flow_duration`, `rider_ping_duration`, `rider_offers_duration`, and `rider_accept_duration` trends. The run summary reports median/p50, p90, and p95 statistics and checks request failure rate. The default initial guardrails are p95 below 5 seconds for a complete create/pay/accept/ready flow, below 1 second for location pings and offer polling, and below 1.5 seconds for offer acceptance. These are configurable (`ORDER_FLOW_P95_MS`, `RIDER_PING_P95_MS`, `RIDER_OFFERS_P95_MS`, `RIDER_ACCEPT_P95_MS`) and are load-test thresholds, not measured latencies or promised SLOs.

The test seeds 100 riders and drives 100 moving rider VUs alongside 20 order VUs creating 10 orders each (200 total). It exercises order creation, mock payments, status transitions, location updates, and offer polling/acceptance. The scenario has not yet been run against a live configured backend, so this repository does not include actual measured latency results.
