import assert from 'node:assert/strict';
import test from 'node:test';

process.env.DATABASE_URL ??= 'postgresql://user:password@localhost:5432/dispatch_engine';

test('reads flat restaurant coordinates', async () => {
  const { restaurantCoordinates } = await import('./dispatch.service.js');
  assert.deepEqual(
    restaurantCoordinates({
      restaurant_lat: 37.7749,
      restaurant_lng: -122.4194,
    }),
    { lat: 37.7749, lng: -122.4194 },
  );
});

test('reads nested pickup coordinates', async () => {
  const { restaurantCoordinates } = await import('./dispatch.service.js');
  assert.deepEqual(
    restaurantCoordinates({
      pickup_location: { latitude: 40.7128, longitude: -74.006 },
    }),
    { lat: 40.7128, lng: -74.006 },
  );
});

test('returns undefined when coordinates are missing', async () => {
  const { restaurantCoordinates } = await import('./dispatch.service.js');
  assert.equal(restaurantCoordinates({ restaurant_id: 'test' }), undefined);
});
