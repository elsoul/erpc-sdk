// Turns the type nodes of rustdoc JSON into text. Two ways to write the same
// type give the same text: aliases are expanded, bounds are sorted, and inline
// bounds move to the `where` clause.

const list = (parts, open = '<', close = '>') =>
  parts.length ? `${open}${parts.join(', ')}${close}` : ''
const forAll = (params) => (params?.length ? `for${list(params.map((p) => p.name))} ` : '')

// `aliasOf(id)` returns the type alias behind an id, if it is one.
// `nameOf(id, written)` returns the path to print for any other id.
//
// `scope` maps generic names to text: `Self` inside an implementation, and the
// parameters of a type alias while it is expanded.
export function typePrinter({ aliasOf, nameOf }) {
  const lifetime = (name, scope) => scope[name] ?? name
  const term = (value, scope) => (value.type ? type(value.type, scope) : value.constant.expr)
  const returns = (output, scope) => (output ? ` -> ${type(output, scope)}` : '')

  function argument(value, scope) {
    if (value === 'infer') return '_'
    if (value.lifetime) return lifetime(value.lifetime, scope)
    return value.const ? value.const.expr : type(value.type, scope)
  }

  function genericArgs(args, scope) {
    if (!args) return ''
    if (args.parenthesized) {
      const { inputs, output } = args.parenthesized
      return `(${inputs.map((node) => type(node, scope)).join(', ')})${returns(output, scope)}`
    }
    const constraints = args.angle_bracketed.constraints.map(({ name, args: own, binding }) => {
      const subject = name + genericArgs(own, scope)
      return binding.equality
        ? `${subject} = ${term(binding.equality, scope)}`
        : `${subject}: ${bounds(binding.constraint, scope)}`
    })
    const values = args.angle_bracketed.args.map((value) => argument(value, scope))
    return list([...values, ...constraints.sort()])
  }

  function expand({ type: target, generics: { params } }, args, scope) {
    const given = (args?.angle_bracketed?.args ?? []).map((value) => argument(value, scope))
    const inner = {}
    for (const { name, kind } of params) {
      const preset = kind.type?.default && type(kind.type.default, inner)
      inner[name] = given.shift() ?? preset ?? (kind.lifetime ? "'_" : name)
    }
    return type(target, inner)
  }

  function path({ name, id, args }, scope) {
    const alias = aliasOf(id)
    return alias ? expand(alias, args, scope) : nameOf(id, name) + genericArgs(args, scope)
  }

  const reference = (value, scope) =>
    (value.lifetime ? `${lifetime(value.lifetime, scope)} ` : '') + (value.is_mutable ? 'mut ' : '')

  const printers = {
    resolved_path: path,
    generic: (name, scope) => scope[name] ?? name,
    primitive: (name) => (name === 'never' ? '!' : name),
    slice: (node, scope) => `[${type(node, scope)}]`,
    array: (node, scope) => `[${type(node.type, scope)}; ${node.len}]`,
    impl_trait: (node, scope) => `impl ${bounds(node, scope)}`,
    borrowed_ref: (node, scope) => `&${reference(node, scope)}${type(node.type, scope)}`,
    raw_pointer: (node, scope) =>
      `*${node.is_mutable ? 'mut' : 'const'} ${type(node.type, scope)}`,
    tuple(nodes, scope) {
      const parts = nodes.map((node) => type(node, scope))
      return parts.length === 1 ? `(${parts[0]},)` : `(${parts.join(', ')})`
    },
    function_pointer: (node, scope) =>
      `${forAll(node.generic_params)}${qualifiers(node.header)}fn${signature(node.sig, scope)}`,
    dyn_trait(node, scope) {
      const traits = node.traits.map((t) => forAll(t.generic_params) + path(t.trait, scope))
      const outlives = node.lifetime ? [lifetime(node.lifetime, scope)] : []
      return `(dyn ${[...traits.sort(), ...outlives].join(' + ')})`
    },
    qualified_path(node, scope) {
      const self = type(node.self_type, scope)
      const owner = node.trait?.name ? `<${self} as ${path(node.trait, scope)}>` : self
      return `${owner}::${node.name}${genericArgs(node.args, scope)}`
    },
  }

  function type(node, scope) {
    const [kind, value] = Object.entries(node)[0]
    if (!printers[kind]) throw new Error(`the type kind "${kind}" is not supported yet`)
    return printers[kind](value, scope)
  }

  const boundList = (values, scope) =>
    values.map((value) => {
      if (value.outlives) return lifetime(value.outlives, scope)
      if (value.use) return `use<${value.use.join(', ')}>`
      const { trait, generic_params: params, modifier } = value.trait_bound
      return `${modifier === 'maybe' ? '?' : ''}${forAll(params)}${path(trait, scope)}`
    })
  const bounds = (values, scope) => boundList(values, scope).sort().join(' + ')

  function generics({ params, where_predicates: predicates }, scope) {
    const names = []
    const demands = new Map()
    const demand = (subject, wanted) => {
      if (wanted.length) demands.set(subject, new Set([...(demands.get(subject) ?? []), ...wanted]))
    }
    for (const { name, kind } of params) {
      if (kind.type?.is_synthetic) continue
      const preset = kind.type?.default ? type(kind.type.default, scope) : kind.const?.default
      const label = kind.const ? `const ${name}: ${type(kind.const.type, scope)}` : name
      names.push(preset ? `${label} = ${preset}` : label)
      demand(name, kind.type ? boundList(kind.type.bounds, scope) : (kind.lifetime?.outlives ?? []))
    }
    for (const predicate of predicates) {
      const { bound_predicate: bound, lifetime_predicate: life } = predicate
      if (bound) {
        const subject = forAll(bound.generic_params) + type(bound.type, scope)
        demand(subject, boundList(bound.bounds, scope))
      } else if (life) demand(life.lifetime, life.outlives)
      else throw new Error('an equality in a where clause is not supported yet')
    }
    const where = [...demands].map(([subject, set]) => `${subject}: ${[...set].sort().join(' + ')}`)
    return { names: list(names), where: where.length ? `where ${where.sort().join(', ')}` : '' }
  }

  const qualifiers = ({ is_const: isConst, is_async: isAsync, is_unsafe: isUnsafe, abi }) =>
    `${isConst ? 'const ' : ''}${isAsync ? 'async ' : ''}${isUnsafe ? 'unsafe ' : ''}` +
    (abi === 'Rust' ? '' : `extern "${typeof abi === 'string' ? abi : Object.keys(abi)[0]}" `)

  function parameter([name, node], scope) {
    if (name === 'self') {
      if (node.generic === 'Self') return 'self'
      const { borrowed_ref: borrowed } = node
      if (borrowed?.type.generic === 'Self') return `&${reference(borrowed, scope)}self`
    }
    // A destructuring pattern is private; a plain name tells arguments apart.
    return `${/^\w+$/.test(name) ? name : '_'}: ${type(node, scope)}`
  }

  function signature({ inputs, output, is_c_variadic: variadic }, scope) {
    const params = inputs.map((input) => parameter(input, scope))
    return `(${[...params, ...(variadic ? ['...'] : [])].join(', ')})${returns(output, scope)}`
  }

  return { bounds, generics, path, qualifiers, signature, type }
}
