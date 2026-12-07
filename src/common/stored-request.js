/**
 * What's stored of a Hapi request (see request-store.js): who sent it, the
 * route it was sent to with the path parameters that filled it in, and its
 * body. The parameters are what the route validated, as the body is.
 *
 * @param {object} request - Hapi request, after validation
 * @param {object} sender
 * @param {string} sender.requestId - its trace ID
 * @param {string} sender.orgId
 * @param {{ clientId: string, clientName: string | null }} sender.client - from getClient
 * @returns {import('./data/request-store.js').StoredRequest}
 */
export const storedRequestOf = (request, { requestId, orgId, client }) => ({
  requestId,
  orgId,
  ...client,
  method: request.method.toUpperCase(),
  path: request.route.path,
  params: { ...request.params },
  payload: request.payload
})
