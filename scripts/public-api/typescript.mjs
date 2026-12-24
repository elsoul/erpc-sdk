// Prints the public API of a TypeScript package, one item per line.
//
// The types come from the built `dist/index.d.cts`, which holds what a user's compiler
// sees and not how the sources are split. `index.d.ts` only exports them again. The values
// and the shape of the clients come from the built module.
//
//   node scripts/public-api/typescript.mjs packages/typescript

import { existsSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const root = resolve(import.meta.dirname, '../..')
const packageDirectory = process.argv[2]
const ts = createRequire(join(root, 'packages/typescript/package.json'))('typescript')

const fail = (message) => {
  console.error(message)
  process.exit(1)
}
if (!['packages/typescript', 'packages/typescript-swqos'].includes(packageDirectory)) {
  fail('Name the package: packages/typescript or packages/typescript-swqos.')
}
const dist = join(root, packageDirectory, 'dist')
const declarationFile = join(dist, 'index.d.cts')
if (!existsSync(declarationFile)) fail(`${declarationFile} is missing. Build the package first.`)
if (readFileSync(join(dist, 'index.d.ts'), 'utf8') !== "export * from './index.cjs'\n") {
  fail('index.d.ts does not export the declarations of index.d.cts.')
}

/**
 * A weekly job rewrites the catalogs. Their names are public API, their content is not:
 * these are printed without a value and without a list of members.
 */
const CATALOG_DATA = /^(TOKEN_(CATALOG|CHAIN_IDS|ASSETS|DEPLOYMENTS|ALIASES|RANKINGS)|DEX_|POOL_DEFINITIONS|NATIVE_WRAP_DEFINITIONS|tokens$|dexes$|pools$)/

const lines = new Set()
const source = ts.createSourceFile(
  'index.d.cts',
  readFileSync(declarationFile, 'utf8'),
  ts.ScriptTarget.Latest,
  true,
)

// The bundler flattens every file into one list of statements, renames what collides
// (`Object$1`) and gives the public names in one export statement at the end.
const declarations = new Map()
const namespaces = new Map()
const exported = new Map()
const exportNames = (statement) =>
  statement.exportClause.elements.map((item) => [
    (item.propertyName ?? item.name).text,
    item.name.text,
  ])
for (const statement of source.statements) {
  if (ts.isExportDeclaration(statement)) {
    for (const [local, name] of exportNames(statement)) {
      exported.set(local, [...(exported.get(local) ?? []), name])
    }
  } else if (ts.isModuleDeclaration(statement)) {
    namespaces.set(statement.name.text, statement.body.statements.flatMap(exportNames))
  } else if (ts.isVariableStatement(statement)) {
    for (const item of statement.declarationList.declarations) {
      declarations.set(item.name.text, [item])
    }
  } else if (statement.name) {
    const name = statement.name.text
    declarations.set(name, [...(declarations.get(name) ?? []), statement])
  } else if (!ts.isImportDeclaration(statement)) {
    fail(`index.d.cts holds a statement this script does not know: ${statement.getText()}`)
  }
}
if (exported.size === 0) fail('index.d.cts exports nothing.')

/** The name a user writes for each declaration. */
const paths = new Map()
const aliasTarget = (name) => {
  const [declaration, ...others] = declarations.get(name) ?? []
  return others.length === 0 && declaration && ts.isTypeAliasDeclaration(declaration) &&
    ts.isTypeReferenceNode(declaration.type) && !declaration.type.typeArguments
    ? declaration.type.typeName.getText()
    : undefined
}
const define = (local, path) => {
  const known = paths.get(local)
  if (known !== undefined && known !== path) lines.add(`${path}: same as ${known}`)
  else paths.set(local, path)
}
/** The names that a declaration is exported with, the one it was declared with first. */
const publicNames = (local) => {
  const own = local.replace(/\$\d+$/, '')
  return exported.get(local).sort((a, b) => (b === own) - (a === own) || (a < b ? -1 : 1))
}
for (const local of exported.keys()) {
  if (!namespaces.has(local)) for (const name of publicNames(local)) define(local, name)
}
for (const [local, [name]] of exported) {
  if (!namespaces.has(local)) continue
  lines.add(`${name}: namespace`)
  for (const [member, memberName] of namespaces.get(local)) {
    // `type sui_X = X` is how the bundler writes a member of a namespace.
    const target = member.startsWith(`${local}_`) ? aliasTarget(member) : undefined
    define(target ?? member, `${name}.${memberName}`)
  }
}

const printer = ts.createPrinter({ removeComments: true })
const print = (node) =>
  printer.printNode(ts.EmitHint.Unspecified, node, source).replace(/\s+/g, ' ').replace(/;$/, '')

const pending = [...paths.keys()]
const publicPath = (local) => {
  if (!paths.has(local)) {
    // A user sees this type and cannot name it.
    paths.set(local, `~${local.replace(/\$\d+$/, '')}`)
    pending.push(local)
  }
  return paths.get(local)
}

/** The text of a node with public names, and with the members of a union in one order. */
const text = (node) => {
  const rename = (name) =>
    ts.isIdentifier(name) && declarations.has(name.text)
      ? ts.factory.createIdentifier(publicPath(name.text))
      : name
  const { transformed: [result] } = ts.transform(node, [(context) => {
    const visit = (child) => {
      const next = ts.visitEachChild(child, visit, context)
      if (ts.isTypeReferenceNode(next)) {
        return ts.factory.updateTypeReferenceNode(next, rename(next.typeName), next.typeArguments)
      }
      if (ts.isTypeQueryNode(next)) {
        return ts.factory.updateTypeQueryNode(next, rename(next.exprName), next.typeArguments)
      }
      if (ts.isExpressionWithTypeArguments(next)) {
        return ts.factory.updateExpressionWithTypeArguments(
          next, rename(next.expression), next.typeArguments,
        )
      }
      if (ts.isUnionTypeNode(next)) {
        const members = [...next.types].sort((a, b) => (print(a) < print(b) ? -1 : 1))
        return ts.factory.updateUnionTypeNode(next, ts.factory.createNodeArray(members))
      }
      return next
    }
    return (start) => ts.visitNode(start, visit)
  }])
  return print(result)
}

const parameters = (node) =>
  node.typeParameters ? `<${node.typeParameters.map(text).join(', ')}>` : ''
const nameOf = (member) =>
  ts.isConstructorDeclaration(member) ? 'constructor' : member.name?.getText()

/**
 * Every member of a class or an interface, and the ancestors a user can name. An ancestor
 * a user cannot name is an internal detail: its members belong to the type itself.
 */
const inherit = (node) => {
  const members = [...node.members]
  const ancestors = []
  for (const { token, types } of node.heritageClauses ?? []) {
    const relation = token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements'
    for (const base of types) {
      const [declaration] = declarations.get(base.expression.getText()) ?? []
      const isNamed = !declaration || exported.has(base.expression.getText())
      if (isNamed || declaration.typeParameters) {
        ancestors.push(`${relation} ${text(base)}`)
        continue
      }
      const inherited = inherit(declaration)
      const own = new Set(members.map(nameOf))
      members.push(...inherited.members.filter((member) => !own.has(nameOf(member))))
      ancestors.push(...inherited.ancestors)
    }
  }
  return { members, ancestors }
}

const printMembers = (path, members) => {
  const seen = new Map()
  const texts = members.map((member) => [nameOf(member), text(member)])
  for (const [name] of texts) seen.set(name, (seen.get(name) ?? 0) + 1)
  const count = new Map()
  for (const [name, body] of texts) {
    count.set(name, (count.get(name) ?? 0) + 1)
    // The compiler takes the first overload that fits, so their order is public.
    const order = name && seen.get(name) > 1 ? ` [overload ${count.get(name)}]` : ''
    lines.add(`${path} :: ${body}${order}`)
  }
}

const isPrivate = (member) =>
  (member.name && ts.isPrivateIdentifier(member.name)) ||
  member.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.PrivateKeyword)

/** A list that the type itself spells out, such as the methods of a chain. */
const printList = (path, type) => {
  const tuple = type && ts.isTypeOperatorNode(type) ? type.type : type
  if (!tuple || !ts.isTupleTypeNode(tuple) || tuple.elements.length < 2) return false
  lines.add(`${path}: const ${tuple === type ? '' : 'readonly '}[ … ]`)
  tuple.elements.forEach((item, index) => lines.add(`${path}[${index}]: ${text(item)}`))
  return true
}

const printDeclaration = (path, node, order) => {
  if (ts.isInterfaceDeclaration(node) || ts.isClassDeclaration(node)) {
    const { members, ancestors } = inherit(node)
    const abstract = node.modifiers?.some(({ kind }) => kind === ts.SyntaxKind.AbstractKeyword)
    lines.add([
      `${path}: ${abstract ? 'abstract ' : ''}`,
      `${ts.isClassDeclaration(node) ? 'class' : 'interface'}${parameters(node)}`,
      ...ancestors.map((ancestor) => ` ${ancestor}`),
      // One private member is enough to make the type nominal.
      members.some(isPrivate) ? ' (has private members)' : '',
    ].join(''))
    printMembers(path, members.filter((member) => !isPrivate(member)))
  } else if (ts.isTypeAliasDeclaration(node)) {
    if (ts.isTypeLiteralNode(node.type)) {
      lines.add(`${path}: type${parameters(node)} = { … }`)
      printMembers(path, node.type.members)
    } else {
      lines.add(`${path}: type${parameters(node)} = ${text(node.type)}`)
    }
  } else if (ts.isFunctionDeclaration(node)) {
    lines.add(`${path}: ${text(node).replace(/^declare /, '')}${order}`)
  } else if (ts.isVariableDeclaration(node)) {
    if (CATALOG_DATA.test(path)) {
      lines.add(`${path}: const (catalog data)`)
    } else if (path.endsWith('_JSON')) {
      lines.add(`${path}: const (JSON document)`)
    } else if (node.type && ts.isTypeLiteralNode(node.type)) {
      lines.add(`${path}: const { … }`)
      printMembers(path, node.type.members)
    } else {
      printList(path, node.type) || lines.add(`${path}: const ${text(node.type ?? node.initializer)}`)
    }
  } else {
    fail(`index.d.cts holds a declaration this script does not know: ${node.getText()}`)
  }
}

for (let index = 0; index < pending.length; index += 1) {
  const local = pending[index]
  const nodes = declarations.get(local)
  if (!nodes) fail(`index.d.cts exports ${local} and does not declare it.`)
  nodes.forEach((node, position) =>
    printDeclaration(
      paths.get(local), node, nodes.length > 1 ? ` [overload ${position + 1}]` : '',
    ))
}

const manifest = JSON.parse(readFileSync(join(root, packageDirectory, 'package.json'), 'utf8'))
for (const [entry, conditions] of Object.entries(manifest.exports)) {
  const names = typeof conditions === 'string' ? 'default' : Object.keys(conditions).join(', ')
  lines.add(`import '${manifest.name}${entry.slice(1)}': ${names}`)
}
lines.add(`engines: node ${manifest.engines.node}`)

const module = await import(pathToFileURL(join(root, packageDirectory, 'dist/index.js')))
const isFlat = (value) => ['string', 'number', 'boolean'].includes(typeof value)
for (const [name, value] of Object.entries(module)) {
  // An export can keep its type and lose its value: `export { type Client }`.
  lines.add(`${name}: ${typeof value} at run time`)
  if (value?.prototype instanceof Error) {
    // What the class sets itself, such as its code. Every constructor takes an empty object.
    for (const [key, item] of Object.entries(new value({}))) {
      if (typeof item === 'string') lines.add(`new ${name}(…).${key} = ${JSON.stringify(item)}`)
    }
  }
  if (CATALOG_DATA.test(name) || name.endsWith('_JSON')) continue
  if (isFlat(value)) {
    lines.add(`${name} = ${JSON.stringify(value)}`)
  } else if (Array.isArray(value) && value.every(isFlat)) {
    value.forEach((item, index) => lines.add(`${name}[${index}] = ${JSON.stringify(item)}`))
  } else if (value && typeof value === 'object' && Object.values(value).every(isFlat)) {
    for (const [key, item] of Object.entries(value)) {
      lines.add(`${name}.${key} = ${JSON.stringify(item)}`)
    }
  }
}

/** What a program without types finds on a client. */
const shapeOf = (value, path = '', depth = 0) => {
  const names = new Set()
  for (let level = value; level && level !== Object.prototype; level = Object.getPrototypeOf(level)) {
    for (const name of Object.getOwnPropertyNames(level)) names.add(name)
  }
  names.delete('constructor')
  const found = typeof value.aNameNoChainHas === 'function'
    ? [`${path}: answers any method name`]
    : []
  for (const name of [...names].sort()) {
    const member = value[name]
    const isNamespace = member !== null && typeof member === 'object' && !Array.isArray(member)
    found.push(`${path}.${name}: ${isNamespace ? 'object' : typeof member}`)
    if (isNamespace && depth < 4) found.push(...shapeOf(member, `${path}.${name}`, depth + 1))
  }
  return found
}

const withKey = { apiKey: 'public-api' }
const clientConfigs = {
  createErpcClient: withKey,
  createTypedErpcClient: withKey,
  createErpcSolanaClient: withKey,
  createErpcEthereumClient: withKey,
  createErpcAvalancheClient: withKey,
  createErpcCloudClient: { accessToken: 'public-api' },
  createMayanSwiftV2BridgeClient: {},
}
const shapes = new Map()
for (const name of Object.keys(module).filter((key) => /^create\w+Client$/.test(key)).sort()) {
  if (!clientConfigs[name]) fail(`Say in this script how to create the client of ${name}.`)
  const shape = shapeOf(module[name](clientConfigs[name]))
  const same = shapes.get(shape.join('\n'))
  if (same) lines.add(`${name}(): has the members of ${same}()`)
  else for (const line of shape) lines.add(`${name}()${line}`)
  shapes.set(shape.join('\n'), name)
}

process.stdout.write(`${[...lines].sort().join('\n')}\n`)
