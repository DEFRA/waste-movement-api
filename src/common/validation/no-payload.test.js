import { validateNoPayload } from './no-payload.js'

describe('validateNoPayload', () => {
  test.for([null, undefined])('accepts no body (%s)', (payload) => {
    expect(validateNoPayload(payload)).toBeNull()
  })

  test.for([{}, { reason: 'x' }, [], '', 'text', Buffer.from('x')])(
    'rejects a body (%s) with a 400',
    (payload) => {
      expect(() => validateNoPayload(payload)).toThrow(
        expect.objectContaining({
          message: 'The request must not have a body',
          output: expect.objectContaining({ statusCode: 400 })
        })
      )
    }
  )
})
