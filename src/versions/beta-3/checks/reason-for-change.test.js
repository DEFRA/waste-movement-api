import { ERROR_TYPE } from '@defra/waste-movement-utils'
import {
  brokerOrDealerEntry,
  classification,
  hazardousWasteItem,
  physicalDetails,
  supportingReference,
  wasteItem
} from '../schemas/test-helpers.js'
import {
  REASON_MAX_LENGTH,
  changesNeedingReason,
  reasonHeaderErrors,
  validateReasonHeader
} from './reason-for-change.js'

const needsReason = (...path) => ({
  message: "'x-reason' is required for a change to this item",
  path,
  type: ERROR_TYPE.NOT_PROVIDED
})

const stored = {
  producer: { wasteSource: 'HOUSEHOLD' },
  wasteItems: [wasteItem],
  supportingReferences: [supportingReference],
  specialHandlingRequirements: 'Keep upright',
  brokerOrDealer: { isPresent: false }
}

describe('changesNeedingReason', () => {
  test('finds nothing when nothing changed', () => {
    expect(changesNeedingReason(stored, structuredClone(stored))).toEqual([])
  })

  test('finds nothing when only a part needing no reason changed', () => {
    expect(
      changesNeedingReason(stored, {
        ...stored,
        producer: { wasteSource: 'COMMERCIAL' },
        collectionDateTime: '2026-01-16T09:30:00Z'
      })
    ).toEqual([])
  })

  test('finds nothing when only the order of keys changed', () => {
    const reordered = Object.fromEntries(Object.entries(stored).reverse())
    reordered.wasteItems = [
      Object.fromEntries(Object.entries(wasteItem).reverse())
    ]

    expect(changesNeedingReason(stored, reordered)).toEqual([])
  })

  test("finds a change to a waste item's classification", () => {
    expect(
      changesNeedingReason(stored, {
        ...stored,
        wasteItems: [
          {
            ...wasteItem,
            classification: { ...classification, ewcCodes: ['200302'] }
          }
        ]
      })
    ).toEqual([needsReason('wasteItems', '0', 'classification')])
  })

  test("finds a change to a waste item's physical details", () => {
    expect(
      changesNeedingReason(stored, {
        ...stored,
        wasteItems: [
          {
            ...wasteItem,
            physicalDetails: { ...physicalDetails, containerCount: 5 }
          }
        ]
      })
    ).toEqual([needsReason('wasteItems', '0', 'physicalDetails')])
  })

  test('finds a change to the supporting references, including leaving them out', () => {
    const { supportingReferences, ...withoutReferences } = stored

    expect(changesNeedingReason(stored, withoutReferences)).toEqual([
      needsReason('supportingReferences')
    ])
  })

  test('finds a change to the special handling requirements', () => {
    expect(
      changesNeedingReason(stored, {
        ...stored,
        specialHandlingRequirements: 'Keep cool'
      })
    ).toEqual([needsReason('specialHandlingRequirements')])
  })

  test('finds a change to the brokers or dealers', () => {
    expect(
      changesNeedingReason(stored, {
        ...stored,
        brokerOrDealer: { isPresent: true, items: [brokerOrDealerEntry] }
      })
    ).toEqual([needsReason('brokerOrDealer')])
  })

  test('finds both parts of an added waste item', () => {
    expect(
      changesNeedingReason(stored, {
        ...stored,
        wasteItems: [wasteItem, hazardousWasteItem]
      })
    ).toEqual([
      needsReason('wasteItems', '1', 'classification'),
      needsReason('wasteItems', '1', 'physicalDetails')
    ])
  })

  test('finds both parts of a removed waste item', () => {
    expect(
      changesNeedingReason(
        { ...stored, wasteItems: [wasteItem, hazardousWasteItem] },
        stored
      )
    ).toEqual([
      needsReason('wasteItems', '1', 'classification'),
      needsReason('wasteItems', '1', 'physicalDetails')
    ])
  })

  test('finds a change of order of the waste items', () => {
    const items = [wasteItem, hazardousWasteItem]

    expect(
      changesNeedingReason(
        { ...stored, wasteItems: items },
        { ...stored, wasteItems: items.toReversed() }
      )
    ).toEqual([
      needsReason('wasteItems', '0', 'classification'),
      needsReason('wasteItems', '1', 'classification')
    ])
  })

  test('finds every change at once', () => {
    expect(
      changesNeedingReason(stored, {
        producer: stored.producer,
        wasteItems: [hazardousWasteItem]
      })
    ).toEqual([
      needsReason('wasteItems', '0', 'classification'),
      needsReason('supportingReferences'),
      needsReason('specialHandlingRequirements'),
      needsReason('brokerOrDealer')
    ])
  })
})

describe('reasonHeaderErrors', () => {
  const headerError = (message, type) => [{ message, path: ['x-reason'], type }]

  test.each([true, false])(
    'accepts a reason when isRequired is %s',
    (isRequired) => {
      expect(
        reasonHeaderErrors({ 'x-reason': 'Booked twice' }, { isRequired })
      ).toEqual([])
    }
  )

  test(`accepts a reason of ${REASON_MAX_LENGTH} characters`, () => {
    expect(
      reasonHeaderErrors(
        { 'x-reason': 'a'.repeat(REASON_MAX_LENGTH) },
        { isRequired: true }
      )
    ).toEqual([])
  })

  test('accepts no reason when it is not required', () => {
    expect(reasonHeaderErrors({}, { isRequired: false })).toEqual([])
  })

  test('rejects no reason when it is required', () => {
    expect(reasonHeaderErrors({}, { isRequired: true })).toEqual(
      headerError("'x-reason' is required", ERROR_TYPE.NOT_PROVIDED)
    )
  })

  test.each(['', '   '])('rejects a blank reason, "%s"', (reason) => {
    expect(
      reasonHeaderErrors({ 'x-reason': reason }, { isRequired: false })
    ).toEqual(
      headerError("'x-reason' must not be blank", ERROR_TYPE.INVALID_VALUE)
    )
  })

  test(`rejects a reason longer than ${REASON_MAX_LENGTH} characters`, () => {
    expect(
      reasonHeaderErrors(
        { 'x-reason': 'a'.repeat(REASON_MAX_LENGTH + 1) },
        { isRequired: true }
      )
    ).toEqual(
      headerError(
        `'x-reason' must NOT have more than ${REASON_MAX_LENGTH} characters`,
        ERROR_TYPE.OUT_OF_RANGE
      )
    )
  })
})

describe('validateReasonHeader', () => {
  test('returns the headers when the reason is valid', () => {
    const headers = { 'x-reason': 'Booked twice' }

    expect(validateReasonHeader({ isRequired: true })(headers)).toBe(headers)
  })

  test('throws a 400 carrying the errors as details when it is not', () => {
    expect(() => validateReasonHeader({ isRequired: true })({})).toThrow(
      expect.objectContaining({
        output: expect.objectContaining({ statusCode: 400 }),
        details: [
          {
            message: "'x-reason' is required",
            path: ['x-reason'],
            type: ERROR_TYPE.NOT_PROVIDED
          }
        ]
      })
    )
  })
})
