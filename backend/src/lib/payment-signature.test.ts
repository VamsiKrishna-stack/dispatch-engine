import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createPaymentSignature,
  verifyPaymentSignature,
} from './payment-signature.js';

test('accepts a valid signed payment webhook', () => {
  const body = Buffer.from('{"type":"payment.succeeded"}');
  const timestamp = '1798278000';
  const signature = createPaymentSignature(body, timestamp, 'test-secret');

  assert.equal(
    verifyPaymentSignature(body, signature, 'test-secret', Number(timestamp)),
    'valid',
  );
});

test('rejects altered bodies and malformed signatures', () => {
  const body = Buffer.from('{"type":"payment.succeeded"}');
  const timestamp = '1798278000';
  const signature = createPaymentSignature(body, timestamp, 'test-secret');

  assert.equal(
    verifyPaymentSignature(Buffer.from('altered'), signature, 'test-secret', Number(timestamp)),
    'invalid',
  );
  assert.equal(verifyPaymentSignature(body, 'invalid', 'test-secret'), 'invalid');
});

test('rejects signatures outside the timestamp tolerance', () => {
  const body = Buffer.from('{"type":"payment.succeeded"}');
  const timestamp = '1798278000';
  const signature = createPaymentSignature(body, timestamp, 'test-secret');

  assert.equal(
    verifyPaymentSignature(body, signature, 'test-secret', Number(timestamp) + 301),
    'expired',
  );
});
