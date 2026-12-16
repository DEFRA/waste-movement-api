import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('common/undocumented-receipt-id.schema.json')

// The same format as Movement and Delivery IDs: a two-digit year prefix
// followed by a six- or seven-character sqid from A–Z and 0–9.
describe('undocumented-receipt-id schema', () => {
  test('accepts a minted undocumented receipt ID', () => {
    expect(validateAjv('25RCP7Q4').valid).toBe(true)
  })

  test('accepts a seven-character suffix', () => {
    expect(validateAjv('267ZCU888').valid).toBe(true)
  })

  test('rejects an empty string', () => {
    expect(validateAjv('').valid).toBe(false)
  })

  test('rejects a letter year prefix', () => {
    expect(validateAjv('YYRCP7Q4').valid).toBe(false)
  })

  test('rejects lowercase characters', () => {
    expect(validateAjv('25rcp7q4').valid).toBe(false)
  })

  test('rejects a suffix shorter than six characters', () => {
    expect(validateAjv('25RCP7Q').valid).toBe(false)
  })

  test('rejects a suffix longer than seven characters', () => {
    expect(validateAjv('2616B2KR70').valid).toBe(false)
  })

  test('rejects a non-string', () => {
    expect(validateAjv(12345678).valid).toBe(false)
  })
})
