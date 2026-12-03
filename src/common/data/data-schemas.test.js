import path from 'node:path'
import { entityNames, loadDataSchemas } from './data-schemas.js'

const fixtures = path.join(import.meta.dirname, 'test-fixtures')

describe('loadDataSchemas', () => {
  const { widget } = loadDataSchemas(fixtures)

  test('finds every entity folder with a schema and indexes', () => {
    expect(entityNames(fixtures)).toEqual(['widget'])
  })

  test("resolves the schema's $refs", () => {
    expect(widget.schema.properties.owner).toEqual({
      bsonType: 'object',
      description: 'Who owns it.',
      additionalProperties: false,
      properties: { name: { bsonType: 'string', description: 'A name.' } }
    })
  })

  test('reads the indexes', () => {
    expect(widget.indexes).toEqual([{ name: 'count_1', key: { count: 1 } }])
  })
})
