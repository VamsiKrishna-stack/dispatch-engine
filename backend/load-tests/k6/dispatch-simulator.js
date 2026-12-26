import http from 'k6/http';
import { check, sleep } from 'k6';
import { Rate, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.BASE_URL || 'http://localhost:3000').replace(/\/$/, '');
const ORDER_VUS = 20;
const ORDERS_PER_VU = 10;
const RIDER_COUNT = 100;
const ORDER_COUNT = ORDER_VUS * ORDERS_PER_VU;
const DURATION = __ENV.K6_DURATION || '5m';

const orderFlowDuration = new Trend('order_flow_duration', true);
const riderPingDuration = new Trend('rider_ping_duration', true);
const riderOffersDuration = new Trend('rider_offers_duration', true);
const riderAcceptDuration = new Trend('rider_accept_duration', true);
const orderFlowSuccess = new Rate('order_flow_success');

const p95 = (name, fallback) => `p(95)<${__ENV[name] || fallback}`;

export const options = {
  setupTimeout: __ENV.K6_SETUP_TIMEOUT || '5m',
  scenarios: {
    create_orders: {
      executor: 'per-vu-iterations',
      vus: ORDER_VUS,
      iterations: ORDERS_PER_VU,
      maxDuration: __ENV.ORDER_SETUP_TIMEOUT || '10m',
      exec: 'createOrderFlow',
    },
    moving_riders: {
      executor: 'constant-vus',
      vus: RIDER_COUNT,
      duration: DURATION,
      gracefulStop: '10s',
      exec: 'moveRider',
    },
  },
  thresholds: {
    http_req_failed: ['rate<0.05'],
    order_flow_success: ['rate==1'],
    order_flow_duration: [p95('ORDER_FLOW_P95_MS', 5000)],
    rider_ping_duration: [p95('RIDER_PING_P95_MS', 1000)],
    rider_offers_duration: [p95('RIDER_OFFERS_P95_MS', 1000)],
    rider_accept_duration: [p95('RIDER_ACCEPT_P95_MS', 1500)],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'max', 'p(90)', 'p(95)'],
};

function assertResponse(response, expectedStatus, description) {
  return check(response, {
    [`${description} returned HTTP ${expectedStatus}`]: (res) =>
      res.status === expectedStatus,
  });
}

export function setup() {
  const near = {
    lat: Number(__ENV.NEAR_LAT || 37.7749),
    lng: Number(__ENV.NEAR_LNG || -122.4194),
  };
  const response = http.post(
    `${BASE_URL}/api/eval/actors`,
    JSON.stringify({
      riders: RIDER_COUNT,
      restaurants: 1,
      customers: ORDER_COUNT,
      near,
      rider_capacity: Number(__ENV.RIDER_CAPACITY || 2),
    }),
    { headers: { 'Content-Type': 'application/json' }, tags: { name: 'seed_actors' } },
  );
  if (!assertResponse(response, 201, 'eval actor creation')) {
    throw new Error(`Could not create evaluation actors: HTTP ${response.status}`);
  }

  const actors = response.json();
  if (
    !Array.isArray(actors.riders) ||
    actors.riders.length !== RIDER_COUNT ||
    !Array.isArray(actors.restaurants) ||
    actors.restaurants.length !== 1 ||
    !Array.isArray(actors.customers) ||
    actors.customers.length !== ORDER_COUNT
  ) {
    throw new Error('Evaluation actor endpoint returned unexpected actor counts');
  }

  return { actors, near, runId: `${Date.now()}-${__VU}` };
}

export function createOrderFlow(data) {
  const flowStartedAt = Date.now();
  const orderIndex = (__VU - 1) * ORDERS_PER_VU + __ITER;
  const customer = data.actors.customers[orderIndex];
  const restaurant = data.actors.restaurants[0];
  let success = false;

  if (!customer || !restaurant) {
    orderFlowSuccess.add(false);
    return;
  }

  const payload = {
    customer_id: customer.id,
    restaurant_id: restaurant.id,
    total: 25.5,
    items: [{ sku: `k6-item-${orderIndex}`, quantity: 1 }],
    restaurant_lat: data.near.lat,
    restaurant_lng: data.near.lng,
    customer_lat: data.near.lat + 0.01,
    customer_lng: data.near.lng + 0.01,
  };

  const createResponse = http.post(
    `${BASE_URL}/api/orders`,
    JSON.stringify(payload),
    {
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': `k6-${data.runId}-${orderIndex}`,
      },
      tags: { name: 'create_order' },
    },
  );
  if (!assertResponse(createResponse, 201, 'order creation')) {
    orderFlowSuccess.add(false);
    return;
  }

  const order = createResponse.json('data.order');
  if (!order || !order.id) {
    orderFlowSuccess.add(false);
    return;
  }

  const paymentResponse = http.post(
    `${BASE_URL}/api/payments/mock/${order.id}`,
    null,
    {
      headers: { Authorization: `Bearer ${customer.token}` },
      tags: { name: 'mock_payment' },
    },
  );
  if (!assertResponse(paymentResponse, 200, 'mock payment')) {
    orderFlowSuccess.add(false);
    return;
  }

  const acceptedResponse = http.post(
    `${BASE_URL}/api/orders/${order.id}/status`,
    JSON.stringify({ status: 'ACCEPTED' }),
    {
      headers: {
        Authorization: `Bearer ${restaurant.token}`,
        'Content-Type': 'application/json',
      },
      tags: { name: 'accept_order' },
    },
  );
  if (!assertResponse(acceptedResponse, 200, 'accept order')) {
    orderFlowSuccess.add(false);
    return;
  }

  const readyResponse = http.post(
    `${BASE_URL}/api/orders/${order.id}/status`,
    JSON.stringify({ status: 'READY' }),
    {
      headers: {
        Authorization: `Bearer ${restaurant.token}`,
        'Content-Type': 'application/json',
      },
      tags: { name: 'ready_order' },
    },
  );
  success = assertResponse(readyResponse, 200, 'ready order');
  orderFlowSuccess.add(success);
  orderFlowDuration.add(Date.now() - flowStartedAt);
}

function moveRiderAndCheckOffers(data, rider) {
  const phase = (__ITER % 360) * (Math.PI / 180);
  const offset = 0.005 + (rider.index % 10) * 0.0005;
  const lat = data.near.lat + Math.sin(phase + rider.index) * offset;
  const lng = data.near.lng + Math.cos(phase + rider.index) * offset;

  const pingResponse = http.post(
    `${BASE_URL}/api/riders/${rider.id}/location`,
    JSON.stringify({ lat, lng }),
    {
      headers: {
        Authorization: `Bearer ${rider.token}`,
        'Content-Type': 'application/json',
      },
      tags: { name: 'rider_location_ping' },
    },
  );
  riderPingDuration.add(pingResponse.timings.duration);
  check(pingResponse, { 'rider location ping succeeded': (res) => res.status === 200 });

  if (__ITER % 2 === 0) {
    const offersResponse = http.get(
      `${BASE_URL}/api/riders/${rider.id}/offers`,
      { tags: { name: 'rider_offers' } },
    );
    riderOffersDuration.add(offersResponse.timings.duration);

    if (!check(offersResponse, { 'rider offers request succeeded': (res) => res.status === 200 })) {
      return;
    }

    const offerGroups = offersResponse.json('offers');
    const offers = Array.isArray(offerGroups) && Array.isArray(offerGroups[0])
      ? offerGroups[0]
      : [];
    if (offers.length > 0) {
      const offer = offers[0];
      const acceptResponse = http.post(
        `${BASE_URL}/api/riders/${rider.id}/offers/${offer.offerId}/accept`,
        null,
        {
          headers: { Authorization: `Bearer ${rider.token}` },
          tags: { name: 'accept_offer' },
        },
      );
      riderAcceptDuration.add(acceptResponse.timings.duration);
    }
  }
}

export function moveRider(data) {
  const riderIndex = (__VU - 1) % data.actors.riders.length;
  const rider = { ...data.actors.riders[riderIndex], index: riderIndex };
  moveRiderAndCheckOffers(data, rider);
  sleep(1);
}
