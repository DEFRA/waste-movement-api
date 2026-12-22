import { MARKER, renderComment } from './spec-diff-comment.js'

const address = (properties) => ({ type: 'object', properties })

// A spec whose POST /things takes a thing with an array of addresses
const spec = (thing) => ({
  paths: {
    '/things': {
      post: {
        requestBody: { content: { 'application/json': { schema: thing } } }
      }
    }
  }
})

describe('renderComment', () => {
  test('draws the changed schemas as cards, and where each is used', () => {
    const base = spec({
      type: 'object',
      properties: {
        name: { type: 'string' },
        size: { type: 'integer' },
        addresses: {
          type: 'array',
          items: address({ postcode: { type: 'string' } })
        }
      },
      required: ['name']
    })
    const head = spec({
      type: 'object',
      properties: {
        name: { type: 'string' },
        colour: { type: 'string' },
        addresses: {
          type: 'array',
          items: address({
            postcode: { type: 'string' },
            country: { type: 'string' }
          })
        }
      },
      required: ['name', 'colour']
    })
    // The shapes of oasdiff's `diff` and `changelog`, as JSON
    const thingChange = {
      required: { added: ['colour'] },
      properties: {
        added: ['colour'],
        deleted: ['size'],
        modified: {
          name: { description: { from: 'a', to: 'b' } },
          addresses: { items: { properties: { added: ['country'] } } }
        }
      }
    }
    const diff = {
      paths: {
        modified: {
          '/things': {
            operations: {
              modified: {
                POST: {
                  requestBody: {
                    content: {
                      modified: { 'application/json': { schema: thingChange } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    const changelog = [
      {
        level: 3,
        text: 'removed the request property `a/b/size`',
        operation: 'POST',
        path: '/things'
      }
    ]

    const body = renderComment({
      changes: [{ version: 'beta-9', base, head, diff, changelog }],
      sha: 'abcdef1234',
      artifactUrl: 'https://example.test/artifact'
    })

    expect(body.startsWith(MARKER)).toBe(true)
    expect(body).toContain(
      '`abcdef1` · [openapi-spec artifact](https://example.test/artifact)'
    )
    expect(body).toContain(
      '#### `beta-9` · ⛔ **1 breaking change**, 1 across endpoints · 1 endpoint changed'
    )
    expect(body).toContain('🟢 ● colour · string')
    expect(body).toContain('🔴 size · integer')
    expect(body).toContain('✏️ 1 field: docs only')
    expect(body).toContain('**addresses[]**\n🟢 country · string')
    // Unquoted, `[` in an edge label breaks Mermaid's parser
    expect(body).toContain('-->|"addresses[]"|')
    expect(body).toContain('| 🟠 | `POST /things` | changed | req | req |')
    expect(body).toContain(
      '- ⛔ removed the request property `size` · `POST /things`'
    )
  })

  test('says when a version is new, or only its docs changed', () => {
    const base = spec({
      type: 'object',
      properties: { name: { type: 'string' } }
    })
    const diff = {
      components: {
        schemas: {
          modified: { thing: { description: { from: 'a', to: 'b' } } }
        }
      }
    }

    const body = renderComment({
      changes: [
        { version: 'beta-3', base, head: base, diff, changelog: [] },
        { version: 'beta-4', head: base }
      ],
      sha: 'abcdef1234',
      artifactUrl: 'https://example.test/artifact'
    })

    expect(body).toContain(
      '#### `beta-3` · ✏️ only titles, descriptions or examples changed'
    )
    expect(body).toContain('#### `beta-4` · 🟢 new version')
    expect(body).not.toContain('```mermaid')
  })
})
