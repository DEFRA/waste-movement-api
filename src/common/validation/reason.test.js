import path from 'node:path'
import { createValidators } from './create-validators.js'
import {
  decodeReason,
  reasonHeaderErrors,
  reasonOf,
  validateReasonHeader
} from './reason.js'

const validators = createValidators(
  path.join(import.meta.dirname, 'test-fixtures')
)

const errorsFor = (reason) =>
  reasonHeaderErrors(
    validators,
    reason === undefined ? {} : { 'x-reason': reason }
  )

const invalidFormat = [
  {
    message:
      "'x-reason' must be an RFC 9651 Display String, %\"…\", with non-ASCII bytes, '%' and '\"' percent-encoded as lower-case UTF-8 hex",
    path: ['x-reason'],
    type: 'InvalidFormat'
  }
]

describe('decodeReason', () => {
  test.each([
    [
      '%"Movement booked twice by mistake."',
      'Movement booked twice by mistake.'
    ],
    ['%"d%c5%b5r gwastraff"', 'dŵr gwastraff'],
    ['%"100%25 sure"', '100% sure'],
    ['%"%22quoted%22"', '"quoted"']
  ])('decodes %s', (displayString, text) => {
    expect(decodeReason(displayString)).toEqual(text)
  })

  test('is null for bytes that are not UTF-8', () => {
    expect(decodeReason('%"%ff"')).toBeNull()
  })
})

describe('reasonHeaderErrors', () => {
  test.each([
    ['plain ASCII', '%"Movement booked twice by mistake."'],
    ['percent-encoded UTF-8', '%"d%c5%b5r gwastraff"'],
    ['280 characters once decoded', `%"${'%c5%b5'.repeat(280)}"`]
  ])('accepts %s', (_, reason) => {
    expect(errorsFor(reason)).toEqual([])
  })

  test('requires it', () => {
    expect(errorsFor(undefined)).toEqual([
      {
        message: "'x-reason' is required",
        path: ['x-reason'],
        type: 'NotProvided'
      }
    ])
  })

  test.each([
    ['plain text, not a Display String', 'Booked twice'],
    ['empty', ''],
    ['an empty Display String', '%""'],
    ['an unencoded non-ASCII character', '%"dŵr"'],
    ['upper-case hex', '%"d%C5%B5r"'],
    ['an unencoded %', '%"100% sure"'],
    ['bytes that are not UTF-8', '%"%ff"']
  ])('rejects %s', (_, reason) => {
    expect(errorsFor(reason)).toEqual(invalidFormat)
  })

  test('rejects a blank reason', () => {
    expect(errorsFor('%"   "')).toEqual([
      {
        message: "'x-reason' must not be blank",
        path: ['x-reason'],
        type: 'InvalidValue'
      }
    ])
  })

  test('rejects more than 280 characters once decoded', () => {
    expect(errorsFor(`%"${'a'.repeat(281)}"`)).toEqual([
      {
        message: "'x-reason' must NOT have more than 280 characters",
        path: ['x-reason'],
        type: 'OutOfRange'
      }
    ])
  })
})

describe('validateReasonHeader', () => {
  const validate = validateReasonHeader(validators)

  test('passes the headers through when the reason is valid', () => {
    const headers = { 'x-reason': '%"Booked twice"' }

    expect(validate(headers)).toBe(headers)
  })

  test('throws a 400 carrying the errors as details', () => {
    expect(() => validate({})).toThrow(
      expect.objectContaining({
        output: expect.objectContaining({ statusCode: 400 }),
        details: errorsFor(undefined)
      })
    )
  })
})

describe('reasonOf', () => {
  test("is the request's reason, decoded", () => {
    expect(
      reasonOf({ headers: { 'x-reason': '%"d%c5%b5r gwastraff"' } })
    ).toEqual('dŵr gwastraff')
  })
})
