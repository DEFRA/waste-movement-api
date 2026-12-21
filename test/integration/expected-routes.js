// The declared set of routes this service exposes.
//
// A new route lands here deliberately, not automatically: route-coverage.test.js
// fails until someone adds it, closing the one real risk of the explicit
// per-endpoint style used by the rest of this suite.
export const expectedRoutes = [
  { method: 'get', path: '/health' },
  { method: 'post', path: '/beta-3/movements' },
  { method: 'get', path: '/beta-3/movements/{movementId}' },
  { method: 'put', path: '/beta-3/movements/{movementId}' },
  { method: 'delete', path: '/beta-3/movements/{movementId}' },
  { method: 'post', path: '/beta-3/movements/{movementId}/collection' },
  { method: 'get', path: '/beta-3/movements/{movementId}/collection' },
  { method: 'put', path: '/beta-3/movements/{movementId}/collection' },
  { method: 'delete', path: '/beta-3/movements/{movementId}/collection' },
  { method: 'post', path: '/beta-3/movements/{movementId}/haz-delivery' },
  { method: 'post', path: '/beta-3/deliveries' },
  { method: 'get', path: '/beta-3/deliveries/{deliveryId}' },
  { method: 'delete', path: '/beta-3/deliveries/{deliveryId}' },
  { method: 'post', path: '/beta-3/deliveries/{deliveryId}/receipt' },
  { method: 'get', path: '/beta-3/deliveries/{deliveryId}/receipt' },
  { method: 'put', path: '/beta-3/deliveries/{deliveryId}/receipt' },
  { method: 'delete', path: '/beta-3/deliveries/{deliveryId}/receipt' },
  { method: 'post', path: '/beta-3/receipts' },
  { method: 'get', path: '/beta-3/receipts/{undocumentedReceiptId}' },
  { method: 'put', path: '/beta-3/receipts/{undocumentedReceiptId}' },
  { method: 'delete', path: '/beta-3/receipts/{undocumentedReceiptId}' },
  { method: 'get', path: '/beta-3/info/movement-details/{movementId}' },
  { method: 'get', path: '/beta-3/info/delivery-details/{deliveryId}' },
  { method: 'get', path: '/beta-3/openapi.json' }
]
