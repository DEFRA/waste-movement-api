// Writes the PR comment that shows how each API version's served OpenAPI
// spec changed (.github/workflows/spec-changes.yml). Per version: a Mermaid
// diagram of the schemas that changed, as cards of their changed fields, each
// drawn once however many places it's inlined in; a table of the endpoints
// changed, saying which of those cards each one's request or response has;
// and oasdiff's changelog, a line per change.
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
// Changed cards given a column in the endpoint table
const MAX_COLUMNS = 6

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
    return { title, change, base, head }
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
    ? [
        {
          line: `✏️ ${docsOnly} field${docsOnly > 1 ? 's' : ''}: docs only`,
          docs: true
        }
      ]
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
 * The cards of a schema added or removed whole, as deep as MAX_DEPTH.
 * @returns {{ nodes: object[], edges: object[] }}
 */
const wholeTree = (card, id) => {
  const rows = wholeRows(card)
  const subtrees = rows.flatMap((row, i) =>
    row.child
      ? [{ ...wholeTree(row.child, `${id}_${i}`), to: `${id}_${i}` }]
      : []
  )
  return {
    nodes: [
      {
        id,
        status: card.status,
        title: card.title,
        subtitle: card.subtitle,
        lines: rows.map((row) => row.line)
      },
      ...subtrees.flatMap((tree) => tree.nodes)
    ],
    edges: subtrees.flatMap((tree) => [
      { from: id, to: tree.to, label: tree.nodes[0].title },
      ...tree.edges
    ])
  }
}

const unique = (items) => [...new Set(items)]

/**
 * Finds, under a changed schema, the cards with changes of their own, and
 * adds them to `cards` (content → { names, lines, links }). A card that only
 * leads to others, such as `data ▸`, isn't one; a card the same as one
 * already found, such as an address inlined in many places, is that one, with
 * its name added.
 * @returns {{ nearest: string[], all: string[] }} the keys of the cards found:
 * the nearest ones, to link to, and all of them
 */
const collectCards = (card, cards) => {
  const rows = changedRows(card)
  const below = rows.map((row) =>
    row.child ? collectCards(row.child, cards) : { nearest: [], all: [] }
  )
  const nearest = unique(below.flatMap((found) => found.nearest))
  const all = unique(below.flatMap((found) => found.all))
  if (!rows.some((row) => !row.child && !row.docs)) {
    return { nearest, all }
  }

  const lines = rows.map((row) => row.line)
  const key = JSON.stringify([lines, nearest])
  const names = cards.get(key)?.names ?? []
  cards.set(key, {
    names: unique([...names, card.title]),
    lines,
    links: nearest
  })
  return { nearest: [key], all: [key, ...all] }
}

/** The request and response schemas an operation's change touches. */
const bodyChanges = (change, baseOperation = {}, headOperation = {}) => {
  const bodies = (side, content = {}, baseContent = {}, headContent = {}) =>
    Object.entries(content.modified ?? {})
      .filter(([, media]) => media.schema)
      .map(([type, media]) => ({
        side,
        card: {
          title: `${side} body`,
          change: media.schema,
          base: baseContent[type]?.schema,
          head: headContent[type]?.schema
        }
      }))
  return [
    ...bodies(
      'request',
      change.requestBody?.content,
      baseOperation.requestBody?.content,
      headOperation.requestBody?.content
    ),
    ...Object.entries(change.responses?.modified ?? {}).flatMap(
      ([status, response]) =>
        bodies(
          'response',
          response.content,
          baseOperation.responses?.[status]?.content,
          headOperation.responses?.[status]?.content
        )
    )
  ]
}

const operationsOf = (pathItem = {}) =>
  Object.keys(pathItem).filter((key) => METHODS.includes(key.toLowerCase()))

/**
 * Each endpoint whose contract changed, with the changed cards its request
 * and response reach: { mark, endpoint, what, uses: { key: Set(sides) } }.
 */
const endpointChanges = ({ diff, base, head }, cards) => {
  const paths = diff.paths ?? {}
  const endpoint = (mark, method, p, what, uses = {}) => ({
    mark,
    endpoint: `${method.toUpperCase()} ${p}`,
    what,
    uses
  })
  const changed = (p, method, change) => {
    const operation = method.toLowerCase()
    const uses = bodyChanges(
      change,
      base.paths?.[p]?.[operation],
      head.paths?.[p]?.[operation]
    ).reduce((acc, { side, card }) => {
      const { all } = collectCards(card, cards)
      return Object.fromEntries([
        ...Object.entries(acc),
        ...all.map((key) => [key, unique([...(acc[key] ?? []), side])])
      ])
    }, {})
    return endpoint('🟠', method, p, 'changed', uses)
  }
  return [
    ...(paths.added ?? []).flatMap((p) =>
      operationsOf(head.paths?.[p]).map((m) => endpoint('🟢', m, p, 'added'))
    ),
    ...(paths.deleted ?? []).flatMap((p) =>
      operationsOf(base.paths?.[p]).map((m) => endpoint('🔴', m, p, 'removed'))
    ),
    ...Object.entries(paths.modified ?? {}).flatMap(([p, change]) => [
      ...(change.operations?.added ?? []).map((m) =>
        endpoint('🟢', m, p, 'added')
      ),
      ...(change.operations?.deleted ?? []).map((m) =>
        endpoint('🔴', m, p, 'removed')
      ),
      ...Object.entries(change.operations?.modified ?? {})
        .filter(([, c]) => hasContractChange(c))
        .map(([m, c]) => changed(p, m, c))
    ])
  ]
}

/** Components added or removed whole, drawn as cards. */
const wholeComponents = ({ diff, base, head }) => {
  const schemas = diff.components?.schemas ?? {}
  const whole = (status, names, schemas, word) =>
    names.map((name) => ({
      title: name,
      subtitle: `component · ${word}`,
      status,
      schema: schemas?.[name],
      depth: 0
    }))
  return [
    ...whole('added', schemas.added ?? [], head.components?.schemas, 'added'),
    ...whole(
      'deleted',
      schemas.deleted ?? [],
      base.components?.schemas,
      'removed'
    )
  ]
}

/** Each changed card's name, made unique: `data (2)` for a second `data`. */
const cardNames = (cards) =>
  [...cards.entries()].reduce((acc, [key, card]) => {
    const name = card.names.join(' / ')
    const taken = Object.values(acc).filter(
      (other) => other === name || other.startsWith(`${name} (`)
    ).length
    return { ...acc, [key]: taken ? `${name} (${taken + 1})` : name }
  }, {})

// Edge labels are quoted: `[` in an unquoted label opens a node shape
const mermaid = ({ cards, names, whole, prefix }) => {
  const keys = [...cards.keys()]
  const ids = Object.fromEntries(keys.map((key, i) => [key, `${prefix}k${i}`]))
  const changedNodes = keys.map((key) => ({
    id: ids[key],
    status: 'modified',
    title: names[key],
    lines: cards.get(key).lines
  }))
  const changedEdges = keys.flatMap((key) =>
    cards.get(key).links.map((link) => ({
      from: ids[key],
      to: ids[link],
      label: names[link]
    }))
  )
  const trees = whole.map((card, i) => wholeTree(card, `${prefix}w${i}`))
  const nodes = [...trees.flatMap((tree) => tree.nodes), ...changedNodes]
  const edges = [...trees.flatMap((tree) => tree.edges), ...changedEdges]
  const shown = (lines) =>
    lines.length > MAX_ROWS
      ? [...lines.slice(0, MAX_ROWS), `… ${lines.length - MAX_ROWS} more`]
      : lines
  const label = (node) =>
    [
      `**${esc(node.title)}**`,
      ...(node.subtitle ? [`_${esc(node.subtitle)}_`] : []),
      ...shown(node.lines).map(esc)
    ].join('\n')
  return [
    '```mermaid',
    'flowchart LR',
    '  classDef added fill:#e6f4ea,stroke:#1e8e3e,color:#0d3b1e',
    '  classDef deleted fill:#fce8e6,stroke:#d93025,color:#5c1410',
    '  classDef modified fill:#fef7e0,stroke:#e37400,color:#4a2600',
    ...nodes.map(
      (node) => `  ${node.id}["\`${label(node)}\`"]:::${node.status}`
    ),
    ...edges.map(
      (edge) => `  ${edge.from} -->|"${esc(edge.label)}"| ${edge.to}`
    ),
    '```'
  ].join('\n')
}

/**
 * The endpoints changed, with a column per changed card saying whether the
 * endpoint's request or response has it.
 */
const endpointTable = (endpoints, names) => {
  const keys = Object.keys(names)
  const columns = keys.slice(0, MAX_COLUMNS)
  const more = keys.length - columns.length
  const cell = (uses, key) =>
    (uses[key] ?? []).map((side) => side.slice(0, 3)).join(', ')
  const header = [
    '',
    'Endpoint',
    '',
    ...columns.map((key) => `\`${names[key]}\``)
  ]
  return [
    `| ${header.join(' | ')} |`,
    `|${header.map(() => '---').join('|')}|`,
    ...endpoints.map(
      ({ mark, endpoint, what, uses }) =>
        `| ${[mark, `\`${endpoint}\``, what, ...columns.map((key) => cell(uses, key))].join(' | ')} |`
    ),
    ...(more ? ['', `_and ${more} more changed cards, in the diagram_`] : [])
  ]
}

const LEVELS = { 3: '⛔ ', 2: '⚠️ ', 1: '' }

// oasdiff names a property by its path (`carrier/address/fullAddress`): by
// its name alone, the same change in many places reads as one
const byName = (text) =>
  text.replace(
    /`([^`]*\/[^`]*)`/g,
    (_, path) => `\`${path.split('/').at(-1)}\``
  )

/** oasdiff's changelog, one line per change, with the endpoints it's in. */
const changelogGroups = (changelog) => {
  const groups = Object.groupBy(
    changelog,
    (entry) => `${entry.level}\n${byName(entry.text)}`
  )
  return Object.entries(groups)
    .map(([key, entries]) => ({
      level: entries[0].level,
      text: key.split('\n')[1],
      endpoints: unique(
        entries.map((e) =>
          e.path ? `${e.operation ?? ''} ${e.path}`.trim() : 'components'
        )
      )
    }))
    .toSorted((a, b) => b.level - a.level)
}

const changelogMarkdown = (groups) =>
  groups
    .map(({ level, text, endpoints }) => {
      const where =
        endpoints.length > 3
          ? `${endpoints.length} endpoints: ${endpoints.map((e) => `\`${e}\``).join(', ')}`
          : endpoints.map((e) => `\`${e}\``).join(', ')
      return `- ${LEVELS[level] ?? ''}${text} · ${where}`
    })
    .join('\n')

const LEGEND =
  '🟢 added · 🔴 removed · 🟠 changed · ● required · ▸ object, drawn as its own card · ✏️ only titles, descriptions or examples changed. A card drawn once may be in many places: the table says where.'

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

  const cards = new Map()
  const endpoints = endpointChanges(change, cards)
  const names = cardNames(cards)
  const whole = wholeComponents(change)
  const groups = changelogGroups(changelog)
  const breaking = groups.filter((group) => group.level === 3).length
  const breakingAll = changelog.filter((entry) => entry.level === 3).length
  const headline = [
    `#### \`${version}\``,
    breaking
      ? `⛔ **${breaking} breaking change${breaking === 1 ? '' : 's'}**, ${breakingAll} across endpoints`
      : '✅ no breaking changes',
    `${endpoints.length} endpoint${endpoints.length === 1 ? '' : 's'} changed`
  ].join(' · ')

  const hasCards = cards.size + whole.length > 0
  const diagram = {
    full: hasCards
      ? [mermaid({ cards, names, whole, prefix: `v${index}` }), '', LEGEND]
      : [],
    'no-diagram': hasCards
      ? ['_The diagram is too large for a comment: see the changelog._']
      : [],
    summary: []
  }[detail]
  const details =
    detail === 'summary'
      ? ['_The changelog is too large for a comment: see the artifact._']
      : [
          '<details><summary>Changelog (oasdiff)</summary>',
          '',
          changelogMarkdown(groups),
          '',
          '</details>'
        ]

  return [
    headline,
    '',
    ...diagram,
    '',
    ...(endpoints.length ? endpointTable(endpoints, names) : []),
    '',
    ...details
  ].join('\n')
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
  const versions = unique([
    ...versionsIn(baseDir),
    ...versionsIn(headDir)
  ]).toSorted()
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
