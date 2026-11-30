import { HTTP_STATUS } from '@defra/waste-movement-utils'
import { requestBasicAuthTest1 } from '#test/data/basic-auth.js'
import { forwardedHeaders } from '#test/data/organisation-headers.js'
import { test as routeTest } from '#test/helpers/route-fixtures.js'
import {
  carrier,
  collectionDateTime,
  collectionSite,
  deliveryDateTime,
  deliverySite,
  householdProducer,
  physicalDetails,
  receiptDateTime,
  receiver,
  treatment,
  wasteItem
} from '../schemas/test-helpers.js'
import { storeDelivery, storeMovements } from '../data/test-helpers.js'
import { collectionName, version } from '../index.js'

vi.mock('#/common/http/waste-tracking.js', () => ({
  createMovementId: vi.fn().mockResolvedValue('26S8EYDJ'),
  createDeliveryId: vi.fn().mockResolvedValue('26S8EYDJ')
}))

const id = '26KMT4Z9'
const codes = {
  'United Kingdom': 'GBR',
  Ireland: 'IRL',
  France: 'FRA',
  Belgium: 'BEL'
}
const notProvided = undefined
const postcode = 'TE1 2PQ'
const fullAddress = '12 Rue de Rivoli, 75001 Paris'

const createMovementPayload = {
  producer: householdProducer,
  collectionDateTime,
  collectionSite,
  intendedCarriers: [carrier],
  intendedReceivers: [receiver],
  wasteItems: [wasteItem]
}
const receiptPayload = {
  receiptDateTime,
  carrier,
  receiver,
  physicalDetails,
  treatments: [treatment]
}
const undocumentedPayload = {
  reasonForNoDeliveryId: 'No delivery was recorded',
  receiptDateTime,
  carrier,
  receiver,
  wasteItems: [{ ...wasteItem, treatments: [treatment] }]
}

// An address in the payload of every endpoint that takes one
const submissions = [
  {
    path: 'movements',
    pointer: '/collectionSite/address',
    payload: (address) => ({
      ...createMovementPayload,
      collectionSite: { ...collectionSite, address }
    })
  },
  {
    path: `movements/${id}/collection`,
    pointer: '/collectionSite/address',
    payload: (address) => ({
      collectionDateTime,
      isDutyOfCareConfirmed: true,
      carrier,
      collectionSite: { ...collectionSite, address }
    })
  },
  {
    path: 'deliveries',
    pointer: '/deliverySite/address',
    payload: (address) => ({
      movementIds: [id],
      deliveryDateTime,
      carrier,
      deliverySite: { ...deliverySite, address }
    })
  },
  {
    path: `deliveries/${id}/receipt`,
    pointer: '/carrier/address',
    payload: (address) => ({
      ...receiptPayload,
      carrier: { ...carrier, address }
    })
  },
  {
    path: 'receipts',
    pointer: '/carrier/address',
    payload: (address) => ({
      ...undocumentedPayload,
      carrier: { ...carrier, address }
    })
  }
]

const receiptAddress = (address) => ({ ...receiver, receiptAddress: address })
const receiptAddressSubmissions = [
  {
    path: 'movements',
    pointer: '/intendedReceivers/0/receiptAddress',
    payload: (address) => ({
      ...createMovementPayload,
      intendedReceivers: [receiptAddress(address)]
    })
  },
  {
    path: `deliveries/${id}/receipt`,
    pointer: '/receiver/receiptAddress',
    payload: (address) => ({
      ...receiptPayload,
      receiver: receiptAddress(address)
    })
  },
  {
    path: 'receipts',
    pointer: '/receiver/receiptAddress',
    payload: (address) => ({
      ...undocumentedPayload,
      receiver: receiptAddress(address)
    })
  }
]

const test = routeTest.extend({
  submit: async ({ server }, use) => {
    await use(({ path, payload }, address) =>
      server.inject({
        method: 'POST',
        url: `/${version.apiVersion}/${path}`,
        payload: payload(address),
        headers: {
          Authorization: `Basic ${requestBasicAuthTest1}`,
          ...forwardedHeaders
        }
      })
    )
  },

  expectRejected: async ({ submit }, use) => {
    await use(async (submission, address, errors) => {
      const { statusCode, result } = await submit(submission, address)

      expect(statusCode).toEqual(HTTP_STATUS.BAD_REQUEST)
      expect(result.errors).toEqual(
        errors.map(({ field, ...error }) => ({
          ...error,
          pointer: `${submission.pointer}/${field}`
        }))
      )
    })
  }
})

const required = (field, message) => ({
  field,
  errorType: 'NotProvided',
  message
})
// "" isn't "not provided": the schema reports it as a value it doesn't accept.
const notRecognised = {
  field: 'countryCode',
  errorType: 'InvalidValue',
  message: expect.stringContaining('must be one of:')
}
const invalidPostcode = {
  field: 'postcode',
  errorType: 'InvalidFormat',
  message: expect.stringContaining('must match pattern')
}

describe('Feature: Declaring the country of an address', () => {
  // A Movement and its Delivery to submit against. Collections and Receipts
  // are unique per Movement and Delivery, so each accepted submission is
  // cleared before the next.
  test.beforeEach(async ({ server }) => {
    for (const name of ['movements', 'deliveries', 'collections', 'receipts']) {
      await server.db.collection(collectionName(name)).deleteMany({})
    }
    await storeMovements(server.db, [id])
    await storeDelivery(server, id, [id])
  })

  describe.for(submissions)('POST /$path', (submission) => {
    describe('Scenario: A submission is accepted when a valid address is declared for its country', () => {
      test.for([
        ['United Kingdom', 'TE1 2PQ', '10 Industrial Way, Test City'],
        ['United Kingdom', 'TE1 2PQ', notProvided],
        ['Ireland', 'D02 X285', '1 Grafton Street, Dublin'],
        ['Ireland', 'D02 X285', notProvided],
        ['France', notProvided, '12 Rue de Rivoli, 75001 Paris'],
        ['Belgium', notProvided, '5 Rue Neuve, 1000 Bruxelles']
      ])(
        '%s, with a postcode of %j and a full address of %j',
        async ([country, postcode, fullAddress], { submit }) => {
          const { statusCode } = await submit(submission, {
            countryCode: codes[country],
            postcode,
            fullAddress
          })

          expect(statusCode).toEqual(HTTP_STATUS.CREATED)
        }
      )
    })

    describe("Scenario: A submission isn't accepted when the country of an address is missing or invalid", () => {
      test('a country not provided is reported as required', async ({
        expectRejected
      }) => {
        await expectRejected(submission, { postcode, fullAddress }, [
          required('countryCode', "'countryCode' is required")
        ])
      })

      test.for([[''], ['Narnia'], ['Unknown']])(
        'a country of %j is reported as not recognised',
        async ([country], { expectRejected }) => {
          await expectRejected(
            submission,
            { countryCode: country, postcode, fullAddress },
            [notRecognised]
          )
        }
      )
    })

    describe.for([
      {
        scenario: 'a United Kingdom address has a missing or invalid postcode',
        countryCode: 'GBR',
        invalid: ['ABC 123', 'D02 X285']
      },
      {
        scenario: 'an Irish address has a missing or invalid Eircode',
        countryCode: 'IRL',
        invalid: ['TE1 2PQ', 'D02']
      }
    ])(
      "Scenario: A submission isn't accepted when $scenario",
      ({ countryCode, invalid }) => {
        test('a postcode not provided is reported as required', async ({
          expectRejected
        }) => {
          await expectRejected(submission, { countryCode }, [
            required(
              'postcode',
              `Required when 'countryCode' is '${countryCode}'`
            )
          ])
        })

        test.for(['', ...invalid])(
          'a postcode of %j is reported as invalid',
          async (value, { expectRejected }) => {
            await expectRejected(submission, { countryCode, postcode: value }, [
              invalidPostcode
            ])
          }
        )
      }
    )

    describe("Scenario: A submission isn't accepted when an address outside the UK and Ireland has a missing full address", () => {
      test('a full address not provided is reported as required', async ({
        expectRejected
      }) => {
        await expectRejected(submission, { countryCode: codes.France }, [
          required(
            'fullAddress',
            "Required unless 'countryCode' is 'GBR' or 'IRL'"
          )
        ])
      })

      test('an empty full address is reported as too short', async ({
        expectRejected
      }) => {
        await expectRejected(
          submission,
          { countryCode: codes.France, fullAddress: '' },
          [
            {
              field: 'fullAddress',
              errorType: 'OutOfRange',
              message: 'must NOT have fewer than 1 characters'
            }
          ]
        )
      })
    })

    describe("Scenario: A submission isn't accepted when an address outside the UK and Ireland includes a postcode", () => {
      test('the postcode is reported as not permitted for that country', async ({
        expectRejected
      }) => {
        await expectRejected(
          submission,
          { countryCode: codes.France, fullAddress, postcode: '75001' },
          [
            {
              field: 'postcode',
              errorType: 'NotAllowed',
              message: "Not allowed unless 'countryCode' is 'GBR' or 'IRL'"
            }
          ]
        )
      })
    })
  })

  describe.for(receiptAddressSubmissions)('POST /$path', (submission) => {
    describe("Scenario: A submission isn't accepted when a receipt address is outside the United Kingdom", () => {
      test.for([
        ['Ireland', { countryCode: 'IRL', postcode: 'D02 X285' }],
        ['France', { countryCode: 'FRA', fullAddress }]
      ])(
        'a country of %s is rejected',
        async ([, address], { expectRejected }) => {
          await expectRejected(submission, address, [
            {
              field: 'countryCode',
              errorType: 'InvalidValue',
              message:
                "Must be 'GBR': the receipt address must be in the United Kingdom"
            }
          ])
        }
      )
    })
  })
})
