// Writes the PR comment that shows how each API version's served OpenAPI
// spec changed (.github/workflows/spec-changes.yml): per version, the
// endpoints changed, a Mermaid diagram of the component schemas changed, as
// cards of their fields, and oasdiff's changelog.
//
// The specs are the ones scripts/publish-specs.js writes, for the PR's base
// and head; oasdiff (https://github.com/oasdiff/oasdiff) does the diffing.
//
//   node scripts/spec-diff-comment.js <baseSpecsDir> <headSpecsDir> <outFile>
//
// with HEAD_SHA and ARTIFACT_URL in the environment, and oasdiff on PATH (or
// OASDIFF its path).
import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

export const MARKER = '<!-- openapi-spec -->'

// GitHub refuses a comment over 65,536 characters
const MAX_BODY = 60_000
// Rows shown on one card, and how deep an added or removed schema's objects
// are drawn (a changed schema is drawn as deep as its changes go)
const MAX_ROWS = 12
const MAX_DEPTH = 2

// Keywords whose changes don't change the contract
const DOCS_KEYWORDS = new Set([
  'title',
  'description',
  'summary',
  'examples',
  'example',
  '$schema',
  'externalDocs'
])
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options']

const MARKS = { added: '🟢', deleted: '🔴', modified: '🟠' }

/**
 * Whether an oasdiff diff node changes more than titles, descriptions and
 * examples. The keys of a `modified` map are names (fields, paths), not
 * keywords, so a field called `description` still counts.
 */
const hasContractChange = (change, keysAreNames = false) => {
  if (change === null || typeof change !== 'object') {
    return true
  }
  if (Array.isArray(change)) {
    return change.length > 0
  }
  return Object.entries(change).some(
    ([key, value]) =>
      (keysAreNames || !DOCS_KEYWORDS.has(key)) &&
      hasContractChange(value, key === 'modified')
  )
}

const isObject = (schema) =>
  Boolean(schema) && (schema.type === 'object' || Boolean(schema.properties))

const typeOf = (schema = {}) => {
  if (schema.const !== undefined) {
    return `= ${JSON.stringify(schema.const)}`
  }
  if (schema.enum) {
    return `enum(${schema.enum.length})`
  }
  if (schema.type === 'array') {
    return `${typeOf(schema.items)}[]`
  }
  if (schema.oneOf || schema.anyOf) {
    return 'one of…'
  }
  return [schema.type].flat().filter(Boolean).join('|') || 'any'
}

// Text in a Mermaid markdown label: quotes and backticks would end it
const esc = (text) =>
  String(text).replaceAll('"', '#quot;').replaceAll('`', '#96;')

const short = (value) => {
  const text = JSON.stringify(value) ?? 'none'
  return text.length > 24 ? `${text.slice(0, 23)}…` : text
}

/** What changed in a field, e.g. `maxLength 100→50, enum +"x"`. */
const describe = (change) =>
  Object.entries(change)
    .filter(([key]) => !['properties', 'required'].includes(key))
    .filter(
      ([key, value]) => !DOCS_KEYWORDS.has(key) && hasContractChange(value)
    )
    .map(([key, value]) => {
      if (value && 'from' in value) {
        return `${key} ${short(value.from)}→${short(value.to)}`
      }
      const added = (value?.added ?? []).map((item) => `+${short(item)}`)
      const deleted = (value?.deleted ?? []).map((item) => `−${short(item)}`)
      return [key, ...added, ...deleted].join(' ')
    })
    .join(', ')

const fieldLine = (mark, name, schema, required, suffix = '') =>
  `${mark} ${required ? '● ' : ''}${name} · ${typeOf(schema)}${suffix}`

/** A card's rows for a schema added or removed whole. */
const wholeRows = ({ status, schema, depth }) =>
  Object.entries(schema?.properties ?? {}).map(([name, property]) => {
    const required = (schema.required ?? []).includes(name)
    if (!isObject(property) || depth >= MAX_DEPTH) {
      return { line: fieldLine(MARKS[status], name, property, required) }
    }
    return {
      line: fieldLine(MARKS[status], name, property, required, ' ▸'),
      child: { title: name, status, schema: property, depth: depth + 1 }
    }
  })

/**
 * The card a changed field is drawn as, if it's an object or an array of
 * them: `lines[]` for an array's items.
 */
const childCard = (title, change, base, head) => {
  if (change.properties && isObject(head)) {
    return { title, status: 'modified', change, base, head }
  }
  if (change.items && head?.type === 'array') {
    return childCard(`${title}[]`, change.items, base?.items, head.items)
  }
  return undefined
}

/** A card's rows for a schema changed: only the fields that changed. */
const changedRows = ({ change, base = {}, head = {} }) => {
  const properties = change.properties ?? {}
  const added = properties.added ?? []
  const deleted = properties.deleted ?? []
  const modified = Object.entries(properties.modified ?? {})
  const nowRequired = new Set(change.required?.added ?? [])
  const nowOptional = new Set(change.required?.deleted ?? [])
  const requiredNote = (name) => {
    if (nowRequired.has(name)) {
      return ' · now required'
    }
    return nowOptional.has(name) ? ' · now optional' : ''
  }
  const baseRequired = new Set(base.required ?? [])
  const headRequired = new Set(head.required ?? [])
  const touched = new Set([...added, ...deleted, ...modified.map(([n]) => n)])

  const addedRows = added.map((name) => ({
    line: fieldLine('🟢', name, head.properties?.[name], headRequired.has(name))
  }))
  const deletedRows = deleted.map((name) => ({
    line: fieldLine('🔴', name, base.properties?.[name], baseRequired.has(name))
  }))
  const modifiedRows = modified
    .filter(([name, c]) => hasContractChange(c) || requiredNote(name))
    .map(([name, c]) => {
      const child = childCard(
        name,
        c,
        base.properties?.[name],
        head.properties?.[name]
      )
      if (child) {
        return {
          line: `🟠 ${name} · ${typeOf(head.properties?.[name])} ▸${requiredNote(name)}`,
          child
        }
      }
      const what = describe(c)
      return {
        line: `🟠 ${name}${what ? ` · ${what}` : ''}${requiredNote(name)}`
      }
    })
  const requiredRows = [...nowRequired, ...nowOptional]
    .filter((name) => !touched.has(name))
    .map((name) => ({ line: `🟠 ${name}${requiredNote(name)}` }))
  const docsOnly = modified.filter(
    ([name, c]) => !hasContractChange(c) && !requiredNote(name)
  ).length
  const docsRows = docsOnly
    ? [{ line: `✏️ ${docsOnly} field${docsOnly > 1 ? 's' : ''}: docs only` }]
    : []

  return [
    ...addedRows,
    ...deletedRows,
    ...modifiedRows,
    ...requiredRows,
    ...docsRows
  ]
}

/**
 * A card and the cards of the objects it links to. A card the same as one
 * already drawn, name included, such as an address inlined in several
 * places, isn't drawn again: its links point to the first. `seen` maps a card's content to its id.
 * @returns {{ root: string, nodes: object[], edges: object[] }}
 */
const cardTree = (card, id, seen) => {
  const rows = card.status === 'modified' ? changedRows(card) : wholeRows(card)
  const subtrees = rows.flatMap((row, i) =>
    row.child
      ? [{ ...cardTree(row.child, `${id}_${i}`, seen), field: row.child.title }]
      : []
  )
  const lines = rows.map((row) => row.line)
  const shown =
    lines.length > MAX_ROWS
      ? [...lines.slice(0, MAX_ROWS), `… ${lines.length - MAX_ROWS} more`]
      : lines
  const content = JSON.stringify([
    card.title,
    card.status,
    shown,
    subtrees.map((tree) => tree.root)
  ])
  const drawn = seen.get(content)
  // A component always gets its own card
  if (drawn && !card.subtitle) {
    return { root: drawn, nodes: [], edges: [] }
  }
  if (!drawn) {
    seen.set(content, id)
  }
  return {
    root: id,
    nodes: [
      {
        id,
        status: card.status,
        title: card.title,
        subtitle: card.subtitle,
        lines: shown
      },
      ...subtrees.flatMap((tree) => tree.nodes)
    ],
    edges: subtrees.flatMap((tree) => [
      { from: id, to: tree.root, label: tree.field },
      ...tree.edges
    ])
  }
}

const componentCards = ({ diff, base, head }) => {
  const schemas = diff.components?.schemas ?? {}
  const baseSchemas = base.components?.schemas ?? {}
  const headSchemas = head.components?.schemas ?? {}
  return [
    ...(schemas.added ?? []).map((name) => ({
      title: name,
      subtitle: 'component · added',
      status: 'added',
      schema: headSchemas[name],
      depth: 0
    })),
    ...(schemas.deleted ?? []).map((name) => ({
      title: name,
      subtitle: 'component · removed',
      status: 'deleted',
      schema: baseSchemas[name],
      depth: 0
    })),
    ...Object.entries(schemas.modified ?? {})
      .filter(([, change]) => hasContractChange(change))
      .map(([name, change]) => ({
        title: name,
        subtitle: 'component',
        status: 'modified',
        change,
        base: baseSchemas[name],
        head: headSchemas[name]
      }))
  ]
}

const mermaid = (cards, prefix) => {
  const seen = new Map()
  const trees = cards.map((card, i) => cardTree(card, `${prefix}${i}`, seen))
  const nodes = trees.flatMap((tree) => tree.nodes)
  const edges = trees.flatMap((tree) => tree.edges)
  const label = (node) =>
    [
      `**${esc(node.title)}**`,
      ...(node.subtitle ? [`_${esc(node.subtitle)}_`] : [])
    ]
      .concat(node.lines.map(esc))
      .join('\n')
  return [
    '```mermaid',
    'flowchart LR',
    '  classDef added fill:#e6f4ea,stroke:#1e8e3e,color:#0d3b1e',
    '  classDef deleted fill:#fce8e6,stroke:#d93025,color:#5c1410',
    '  classDef modified fill:#fef7e0,stroke:#e37400,color:#4a2600',
    ...nodes.map(
      (node) => `  ${node.id}["\`${label(node)}\`"]:::${node.status}`
    ),
    ...edges.map((edge) => `  ${edge.from} -->|${esc(edge.label)}| ${edge.to}`),
    '```'
  ].join('\n')
}

const operationsOf = (pathItem = {}) =>
  Object.keys(pathItem).filter((key) => METHODS.includes(key.toLowerCase()))

/** [mark, "METHOD /path", what] for each endpoint whose contract changed. */
const endpointRows = ({ diff, base, head }) => {
  const paths = diff.paths ?? {}
  const row = (mark, method, p, what) => [
    mark,
    `\`${method.toUpperCase()} ${p}\``,
    what
  ]
  return [
    ...(paths.added ?? []).flatMap((p) =>
      operationsOf(head.paths?.[p]).map((m) => row('🟢', m, p, 'added'))
    ),
    ...(paths.deleted ?? []).flatMap((p) =>
      operationsOf(base.paths?.[p]).map((m) => row('🔴', m, p, 'removed'))
    ),
    ...Object.entries(paths.modified ?? {}).flatMap(([p, change]) => [
      ...(change.operations?.added ?? []).map((m) => row('🟢', m, p, 'added')),
      ...(change.operations?.deleted ?? []).map((m) =>
        row('🔴', m, p, 'removed')
      ),
      ...Object.entries(change.operations?.modified ?? {})
        .filter(([, c]) => hasContractChange(c))
        .map(([m]) => row('🟠', m, p, 'changed'))
    ])
  ]
}

const LEVELS = { 3: '⛔ ', 2: '⚠️ ', 1: '' }

/** oasdiff's changelog, as a list under each endpoint. */
const changelogMarkdown = (changelog) => {
  const byEndpoint = Object.groupBy(changelog, (entry) =>
    entry.path ? `${entry.operation ?? ''} ${entry.path}`.trim() : 'Components'
  )
  return Object.entries(byEndpoint)
    .map(([endpoint, entries]) =>
      [
        `**\`${endpoint}\`**`,
        ...entries.map((entry) => `- ${LEVELS[entry.level] ?? ''}${entry.text}`)
      ].join('\n')
    )
    .join('\n\n')
}

const LEGEND =
  '🟢 added · 🔴 removed · 🟠 changed · ● required · ▸ object, drawn as its own card · ✏️ only titles, descriptions or examples changed'

/**
 * One version's section of the comment.
 * @param {object} change - { version, base, head, diff, changelog }; base,
 * head and diff are absent for a version added or removed whole
 * @param {'full' | 'no-diagram' | 'summary'} detail
 */
const versionSection = (change, detail, index) => {
  const { version, base, head, diff, changelog } = change
  if (!base) {
    return `#### \`${version}\` · 🟢 new version`
  }
  if (!head) {
    return `#### \`${version}\` · 🔴 version removed`
  }

  if (Object.keys(diff).length === 0) {
    return `#### \`${version}\` · no changes`
  }
  if (!hasContractChange(diff)) {
    return `#### \`${version}\` · ✏️ only titles, descriptions or examples changed`
  }

  const endpoints = endpointRows(change)
  const cards = componentCards(change)
  const breaking = changelog.filter((entry) => entry.level === 3).length
  const headline = [
    `#### \`${version}\``,
    breaking ? `⛔ **${breaking} breaking**` : '✅ no breaking changes',
    `${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'} changed`
  ].join(' · ')

  const table = endpoints.length
    ? [
        '| | Endpoint | |',
        '|---|---|---|',
        ...endpoints.map((r) => `| ${r.join(' | ')} |`)
      ]
    : []
  const diagram = {
    full: cards.length ? [mermaid(cards, `v${index}c`), '', LEGEND] : [],
    'no-diagram': cards.length
      ? [
          `_${cards.length} schema cards are too large for a comment: see the changelog._`
        ]
      : [],
    summary: []
  }[detail]
  const details =
    detail === 'summary'
      ? ['_The changelog is too large for a comment: see the artifact._']
      : [
          '<details><summary>Changelog (oasdiff)</summary>',
          '',
          changelogMarkdown(changelog),
          '',
          '</details>'
        ]

  return [headline, '', ...table, '', ...diagram, '', ...details].join('\n')
}

/**
 * The comment's body: the largest of full, no diagrams, or summary only
 * that fits in a GitHub comment.
 * @param {object} options
 * @param {object[]} options.changes - one per version, see versionSection
 * @param {string} options.sha - the PR head commit
 * @param {string} options.artifactUrl - the published specs
 */
export const renderComment = ({ changes, sha, artifactUrl }) => {
  const body = (detail) =>
    [
      MARKER,
      '### OpenAPI spec changed',
      `As of \`${sha.slice(0, 7)}\` · [openapi-spec artifact](${artifactUrl})`,
      '',
      ...changes.map((change, i) => versionSection(change, detail, i))
    ].join('\n')
  const bodies = ['full', 'no-diagram', 'summary'].map(body)
  return bodies.find((text) => text.length <= MAX_BODY) ?? bodies.at(-1)
}

const readJson = (file) => JSON.parse(readFileSync(file, 'utf-8'))

const oasdiff = (args) =>
  JSON.parse(
    execFileSync(
      process.env.OASDIFF ?? 'oasdiff',
      [...args, '--format', 'json'],
      {
        encoding: 'utf-8',
        maxBuffer: 64 * 1024 * 1024
      }
    )
  )

const versionsIn = (dir) =>
  existsSync(dir)
    ? readdirSync(dir).filter((v) =>
        existsSync(path.join(dir, v, 'openapi.json'))
      )
    : []

/** Reads each version's base and head spec and diffs them with oasdiff. */
const diffVersions = (baseDir, headDir) => {
  const versions = [
    ...new Set([...versionsIn(baseDir), ...versionsIn(headDir)])
  ].toSorted()
  return versions.map((version) => {
    const baseFile = path.join(baseDir, version, 'openapi.json')
    const headFile = path.join(headDir, version, 'openapi.json')
    const base = existsSync(baseFile) ? readJson(baseFile) : undefined
    const head = existsSync(headFile) ? readJson(headFile) : undefined
    if (!base || !head) {
      return { version, base, head }
    }
    return {
      version,
      base,
      head,
      diff: oasdiff(['diff', baseFile, headFile]),
      changelog: oasdiff(['changelog', baseFile, headFile])
    }
  })
}

if (import.meta.filename === process.argv[1]) {
  const [baseDir, headDir, outFile] = process.argv.slice(2)
  if (!outFile) {
    console.error(
      'Usage: node scripts/spec-diff-comment.js <baseSpecsDir> <headSpecsDir> <outFile>'
    )
    process.exit(1)
  }
  if (!existsSync(baseDir)) {
    console.error(`No base specs at ${baseDir}`)
    process.exit(1)
  }
  const body = renderComment({
    changes: diffVersions(baseDir, headDir),
    sha: process.env.HEAD_SHA ?? 'unknown',
    artifactUrl: process.env.ARTIFACT_URL ?? ''
  })
  writeFileSync(outFile, body)
  console.log(`Wrote ${outFile} (${body.length} characters)`)
}
