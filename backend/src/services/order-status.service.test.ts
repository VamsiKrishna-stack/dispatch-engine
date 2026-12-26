import assert from 'node:assert/strict';
import test from 'node:test';
import {
  canRoleTransition,
  isLegalStatusTransition,
  type OrderStatus,
} from './order-status.service.js';

test('allows the forward order lifecycle', () => {
  const transitions: Array<[OrderStatus, OrderStatus]> = [
    ['PLACED', 'ACCEPTED'],
    ['ACCEPTED', 'READY'],
    ['READY', 'PICKED_UP'],
    ['PICKED_UP', 'DELIVERED'],
  ];

  for (const [current, target] of transitions) {
    assert.equal(isLegalStatusTransition(current, target), true);
  }
});

test('rejects backward and skipped transitions', () => {
  assert.equal(isLegalStatusTransition('READY', 'PLACED'), false);
  assert.equal(isLegalStatusTransition('PLACED', 'READY'), false);
  assert.equal(isLegalStatusTransition('DELIVERED', 'CANCELED'), false);
  assert.equal(isLegalStatusTransition('PICKED_UP', 'CANCELED'), false);
});

test('allows cancellation only before pickup', () => {
  assert.equal(isLegalStatusTransition('PLACED', 'CANCELED'), true);
  assert.equal(isLegalStatusTransition('ACCEPTED', 'CANCELED'), true);
  assert.equal(isLegalStatusTransition('READY', 'CANCELED'), true);
  assert.equal(isLegalStatusTransition('PICKED_UP', 'CANCELED'), false);
});

test('enforces role permissions for transitions', () => {
  assert.equal(canRoleTransition('restaurant', 'PLACED', 'ACCEPTED'), true);
  assert.equal(canRoleTransition('customer', 'PLACED', 'ACCEPTED'), false);
  assert.equal(canRoleTransition('rider', 'READY', 'PICKED_UP'), true);
  assert.equal(canRoleTransition('restaurant', 'READY', 'PICKED_UP'), false);
  assert.equal(canRoleTransition('customer', 'READY', 'CANCELED'), true);
  assert.equal(canRoleTransition('rider', 'READY', 'CANCELED'), false);
  assert.equal(canRoleTransition('admin', 'PICKED_UP', 'DELIVERED'), true);
});
