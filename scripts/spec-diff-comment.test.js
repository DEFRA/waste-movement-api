import { MARKER, renderComment } from './spec-diff-comment.js'

const spec = (properties, required) => ({
  paths: { '/things': { post: {} } },
  components: { schemas: { thing: { type: 'object', properties, required } } }
})

describe('renderComment', () => {
  test('draws the changed fields of a component as a card', () => {
    const base = spec({ name: { type: 'string' }, size: { type: 'integer' } }, [
      'name'
    ])
    const head = spec(
      { name: { type: 'string' }, colour: { type: 'string' } },
      ['name', 'colour']
    )
    // The shape oasdiff's `diff --format json` and `changelog --format json` give
    const diff = {
      paths: {
        modified: { '/things': { operations: { modified: { POST: {} } } } }
      },
      components: {
        schemas: {
          modified: {
            thing: {
              required: { added: ['colour'] },
              properties: {
                added: ['colour'],
                deleted: ['size'],
                modified: { name: { description: { from: 'a', to: 'b' } } }
              }
            }
          }
        }
      }
    }
    const changelog = [
      { level: 3, text: 'removed `size`', operation: 'POST', path: '/things' }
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
      '#### `beta-9` · ⛔ **1 breaking** · 0 endpoints changed'
    )
    expect(body).toContain('```mermaid')
    expect(body).toContain('🟢 ● colour · string')
    expect(body).toContain('🔴 size · integer')
    expect(body).toContain('✏️ 1 field: docs only')
    expect(body).toContain('- ⛔ removed `size`')
  })

  test('says when a version is new, or only its docs changed', () => {
    const base = spec({ name: { type: 'string' } })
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
