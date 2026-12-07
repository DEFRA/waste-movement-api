import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('common/reason.schema.json')

describe('Feature: Schema - the reason for a correction or cancellation', () => {
  describe('Scenario: The reason is a Display String', () => {
    test.each([
      ['plain ASCII text', '%"Movement booked twice by mistake."'],
      ['percent-encoded UTF-8', '%"d%c5%b5r gwastraff"'],
      ['an encoded quote and percent sign', '%"%22100%25%22 wrong"']
    ])('validation passes for %s', (_, reason) => {
      expect(validateAjv(reason).valid).toBe(true)
    })
  })

  describe('Scenario: The reason is not a Display String', () => {
    test.each([
      ['a plain string', 'Movement booked twice by mistake.'],
      ['a quoted string without %', '"Movement booked twice"'],
      ['an empty Display String', '%""'],
      ['raw non-ASCII', '%"dŵr gwastraff"'],
      ['upper-case hex', '%"d%C5%B5r"'],
      ['an unencoded quote', '%"say "hi""'],
      ['an unencoded percent sign', '%"100% wrong"'],
      ['a line break', '%"line one\nline two"']
    ])('validation fails for %s', (_, reason) => {
      expect(validateAjv(reason).valid).toBe(false)
    })
  })

  describe('Scenario: The reason is too long to be 280 characters', () => {
    test('validation passes at 280 characters of 4 encoded bytes each', () => {
      expect(validateAjv(`%"${'%f0%9f%98%80'.repeat(280)}"`).valid).toBe(true)
    })

    test('validation fails beyond that', () => {
      expect(validateAjv(`%"${'%f0%9f%98%80'.repeat(280)}a"`).valid).toBe(false)
    })
  })
})
