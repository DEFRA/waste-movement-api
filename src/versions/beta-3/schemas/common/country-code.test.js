import { validatorFor } from '../test-helpers.js'

const validateAjv = validatorFor('common/country-code.schema.json')

describe('country code schema', () => {
  test.each(['GBR', 'IRL', 'FRA', 'BEL', 'IMN', 'JEY', 'GGY'])(
    'accepts the ISO 3166-1 alpha-3 code %s',
    (country) => {
      expect(validateAjv(country).valid).toBe(true)
    }
  )

  test.each([['Narnia'], ['Unknown'], [''], ['GB'], ['gbr'], ['ZZZ'], [826]])(
    'rejects %j',
    (country) => {
      expect(validateAjv(country).valid).toBe(false)
    }
  )
})
