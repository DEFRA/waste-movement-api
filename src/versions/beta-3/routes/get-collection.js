import { betaHandler } from '#/common/beta-handler.js'
import { fromPayload } from '#/common/data/payload.js'
import { findCurrentRequest, toMeta } from './current-request.js'
import { findOwnCollection } from './find-own-collection.js'

export const getCollection = (version) => ({
  method: 'GET',
  path: '/movements/{movementId}/collection',
  options: {
    description: 'Get the Collection for a Movement',
    notes:
      'Returns the latest version of the Collection the organisation recorded for a Movement, in the shape `PUT` accepts, with its revision and when it was last changed. Another organisation’s Collection is a 404, as for an ID that has not been issued; a Movement of the organisation’s with none recorded, or whose Collection was cancelled, is a 404 saying none has been recorded.',
    validate: {
      params: version.validators.request('collection/movement-id-params')
    },
    response: {
      status: {
        200: version.validators.response('collection/get-collection-response')
      }
    }
  },
  handler: betaHandler(version, async (context) => {
    const { request, orgId, respond } = context
    const { movementId } = request.params

    const collection = await findOwnCollection(version, request.db, {
      movementId,
      orgId
    })
    const currentRequest = await findCurrentRequest(
      version,
      request.db,
      'collection',
      collection
    )

    return respond(fromPayload(currentRequest.payload), {
      meta: toMeta(collection)
    })
  })
})
