import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgresql://user:password@localhost:5432/dispatch_engine';

const { classifyDelayReason, fallbackIntent } = await import('./support.service.js');

const emptyDispatch = {
  active_offers: [],
  expired_offers: [],
  retry_count: 0,
  last_failure_reason: null,
};

test('classifies known order delay reasons from tool data', () => {
  assert.equal(
    classifyDelayReason(
      { status: 'PLACED', paid: false, assigned_rider_id: null },
      emptyDispatch,
    ),
    'PAYMENT_PENDING',
  );
  assert.equal(
    classifyDelayReason(
      { status: 'ACCEPTED', paid: true, assigned_rider_id: null },
      emptyDispatch,
    ),
    'KITCHEN_PREP',
  );
  assert.equal(
    classifyDelayReason(
      { status: 'READY', paid: true, assigned_rider_id: null },
      { ...emptyDispatch, retry_count: 2 },
    ),
    'OFFER_TIMEOUT_ROTATION',
  );
  assert.equal(
    classifyDelayReason(
      { status: 'READY', paid: true, assigned_rider_id: null },
      { ...emptyDispatch, last_failure_reason: 'NO_RIDER_AVAILABLE' },
    ),
    'NO_RIDER_AVAILABLE',
  );
  assert.equal(
    classifyDelayReason(
      { status: 'PICKED_UP', paid: true, assigned_rider_id: 'rider-id' },
      emptyDispatch,
    ),
    'IN_TRANSIT_DELAY',
  );
  assert.equal(
    classifyDelayReason(
      { status: 'DELIVERED', paid: true, assigned_rider_id: 'rider-id' },
      emptyDispatch,
    ),
    'NONE',
  );
});

test('classifies common support questions deterministically', () => {
  assert.equal(fallbackIntent('Where is my order?'), 'where');
  assert.equal(fallbackIntent('Why is it late?'), 'delay');
  assert.equal(fallbackIntent('Can I change my order?'), 'general');
});
