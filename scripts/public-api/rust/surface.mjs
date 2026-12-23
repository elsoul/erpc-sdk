// Walks one rustdoc JSON document from the crate root and returns the set of
// lines that describe what a user of the crate can name.
import { attributes, initializer, matchTable } from './source.mjs'
import { typePrinter } from './types.mjs'

// A scheduled job rewrites these files, so their values are data, not surface.
const CATALOG_SOURCE = /\/generated\/(token_catalog|dex_catalog|token_rankings)\b/
const AUTO_TRAITS = ['Send', 'Sync', 'Unpin', 'UnwindSafe', 'RefUnwindSafe']
const SHORT_NAMES = new Map(
  [
    ...['alloc::boxed::Box', 'alloc::string::String', 'alloc::vec::Vec', 'core::clone::Clone'],
    ...['core::cmp::Eq', 'core::cmp::Ord', 'core::cmp::PartialEq', 'core::cmp::PartialOrd'],
    ...['core::convert::AsRef', 'core::convert::From', 'core::convert::Into'],
    ...['core::convert::TryFrom', 'core::convert::TryInto', 'core::default::Default'],
    ...['core::marker::Copy', 'core::marker::Send', 'core::marker::Sized', 'core::marker::Sync'],
    ...['core::marker::Unpin', 'core::option::Option', 'core::result::Result'],
    ...['core::panic::unwind_safe::UnwindSafe', 'core::panic::unwind_safe::RefUnwindSafe'],
  ].map((name) => [name, name.split('::').at(-1)]),
)

const kindOf = (item) => Object.keys(item.inner)[0]
const isCatalog = (item) => CATALOG_SOURCE.test(item.span?.filename ?? '')
const unsupported = (kind, name) => {
  throw new Error(`the item kind "${kind}" of ${name} is not supported yet`)
}

export function surface({ index, paths, root }) {
  const lines = new Set()
  const publicPaths = new Map()
  // Private items that a public signature mentions.
  const unnameable = new Set()
  const cycles = []
  const items = Object.values(index)
  const enumOf = new Map(
    items.flatMap(({ id, inner }) => (inner.enum?.variants ?? []).map((variant) => [variant, id])),
  )
  const isLocal = (id) => (index[id] ?? paths[id])?.crate_id === 0
  const aliasOf = (id) => (isLocal(id) ? index[id]?.inner.type_alias : undefined)
  const emit = (name, ...parts) => lines.add(`${name}: ${parts.filter(Boolean).join(' ')}`)
  const { bounds, generics, path, qualifiers, signature, type } = typePrinter({ aliasOf, nameOf })

  function canonical(id) {
    const depth = (name) => name.split('::').length
    return publicPaths.get(id)?.toSorted((a, b) => depth(a) - depth(b) || (a < b ? -1 : 1))
  }

  function nameOf(id, written) {
    if (!isLocal(id)) {
      const full = paths[id]?.path.join('::')
      if (!full) throw new Error(`the path of ${written} is unknown`)
      return SHORT_NAMES.get(full) ?? full
    }
    if (publicPaths.has(id)) return canonical(id)[0]
    unnameable.add(id)
    return `~${index[id]?.name ?? written.split('::').at(-1)}`
  }

  // ---- Public paths ----

  function record(id, name, parents) {
    publicPaths.set(id, [...(publicPaths.get(id) ?? []), name])
    if (index[id].inner.module && !isCatalog(index[id])) crawl(id, name, parents)
  }

  function crawl(id, name, parents) {
    // A module can re-export one of its own ancestors; that has no end.
    if (parents.includes(id)) {
      cycles.push([name, id])
      return
    }
    const { module, enum: choice } = index[id].inner
    for (const child of module ? module.items : choice.variants) {
      const item = index[child]
      if (!item || (module && item.visibility !== 'public')) continue
      if (item.inner.use) reexport(item.inner.use, name, [...parents, id])
      else record(child, `${name}::${item.name}`, [...parents, id])
    }
  }

  function reexport({ id, name, source, is_glob: isGlob }, owner, parents) {
    if (!isLocal(id)) emit(`${owner}::${isGlob ? '*' : name}`, 'use', source)
    else if (isGlob) crawl(id, owner, parents)
    else if (index[id].inner.use) reexport({ ...index[id].inner.use, name }, owner, parents)
    else record(id, `${owner}::${name}`, parents)
  }

  // ---- Items ----

  function valueOf(item, seen = []) {
    const inner = item.inner[kindOf(item)]
    const { expr, value } = inner.const ?? { expr: inner.expr ?? inner.value }
    if (value) return value.replace(/_?[iu](8|16|32|64|128|size)$/, '').replaceAll('_', '')
    if (!expr || expr === '_' || expr === '&_') return initializer(item)
    if (!/^(\w+::)*[A-Z][A-Z0-9_]*$/.test(expr)) return expr
    // The value is the name of another constant, which can be private.
    const wanted = expr.split('::').filter((part) => !/^(crate|self|super)$/.test(part))
    const targets = items.filter(({ id, inner: { constant } }) => {
      if (!constant || id === item.id || seen.includes(id)) return false
      return wanted.every((part, i) => paths[id]?.path.at(i - wanted.length) === part)
    })
    const values = new Set(targets.map((target) => valueOf(target, [...seen, item.id])))
    return values.size === 1 ? [...values][0] : undefined
  }

  function constant(name, item, keyword, scope = {}, after = '') {
    const value = isCatalog(item) ? undefined : valueOf(item)
    const text = type(item.inner[kindOf(item)].type, scope)
    emit(name, attributes(item), keyword, text, value && `= ${value}`, after)
  }

  function callable(name, item, scope = {}, after = '') {
    const { sig, header, generics: own, has_body: hasBody } = item.inner.function
    const { names, where } = generics(own, scope)
    const call = `${qualifiers(header)}fn${names}${signature(sig, scope)}`
    emit(name, attributes(item), !hasBody && 'required', call, where, after)
  }

  function member(name, item, scope, after) {
    const kind = kindOf(item)
    if (kind === 'assoc_const') return constant(name, item, 'const', scope, after)
    if (kind === 'function') return callable(name, item, scope, after)
    if (kind !== 'assoc_type') return unsupported(kind, name)
    const { type: preset, bounds: wanted, generics: own } = item.inner.assoc_type
    const { names, where } = generics(own, scope)
    const demanded = wanted.length > 0 && `: ${bounds(wanted, scope)}`
    return emit(name, `type${names}`, demanded, preset && `= ${type(preset, scope)}`, where, after)
  }

  function fields(name, ids, isVariant) {
    ids.forEach((id, position) => {
      const field = index[id]
      if (!isVariant && field.visibility !== 'public') return
      const label = /^\d+$/.test(field.name) ? position : field.name
      emit(`${name}.${label}`, attributes(field), type(field.inner.struct_field, {}))
    })
  }

  function layout(kind) {
    if (kind.tuple) return ['tuple', kind.tuple]
    const named = kind.struct ?? (kind.plain?.fields && kind.plain)
    return named ? ['', named.fields] : ['unit', []]
  }

  const renderers = {
    module: (name, item) => emit(name, 'mod', isCatalog(item) && '(catalog data)'),
    function: (name, item) => callable(name, item),
    constant: (name, item) => constant(name, item, 'const'),
    static: (name, item) =>
      constant(name, item, item.inner.static.is_mutable ? 'static mut' : 'static'),
    type_alias(name, item) {
      const { names, where } = generics(item.inner.type_alias.generics, {})
      emit(name, attributes(item), `type${names} = ${type(item.inner.type_alias.type, {})}`, where)
    },
    struct(name, item) {
      const { names, where } = generics(item.inner.struct.generics, {})
      const [shape, ids] = layout(item.inner.struct.kind)
      // A user can build the value with a literal only without private fields.
      const isClosed = ids.some((id) => index[id].visibility !== 'public')
      const note = isClosed && '(has private fields)'
      emit(name, attributes(item), shape, `struct${names}`, where, note)
      fields(name, ids, false)
    },
    enum(name, item) {
      const { names, where } = generics(item.inner.enum.generics, {})
      const variants = item.inner.enum.variants.map((id) => index[id])
      // The order decides `as` casts and derived comparisons.
      const order = `{ ${variants.map((variant) => variant.name).join(', ')} }`
      emit(name, attributes(item), `enum${names}`, order, where)
      for (const variant of variants) {
        const { kind, discriminant } = variant.inner.variant
        const [shape, ids] = layout(kind)
        const value = discriminant && `= ${discriminant.value}`
        emit(`${name}::${variant.name}`, attributes(variant), shape, 'variant', value)
        fields(`${name}::${variant.name}`, ids, true)
      }
    },
    trait(name, item) {
      const node = item.inner.trait
      const { names, where } = generics(node.generics, {})
      const parents = node.bounds.length > 0 && `: ${bounds(node.bounds, {})}`
      const keyword = `${node.is_unsafe ? 'unsafe ' : ''}trait${names}`
      const note = node.is_dyn_compatible && '(dyn compatible)'
      emit(name, attributes(item), keyword, parents, where, note)
      for (const id of node.items) member(`${name}::${index[id].name}`, index[id], {})
    },
  }

  function render(id) {
    const item = index[id]
    if (!item) return
    if (enumOf.has(id)) {
      // The enum prints its variants; what is left is a re-export of one.
      const owner = nameOf(enumOf.get(id), '')
      for (const alias of canonical(id)) emit(alias, 'use', `${owner}::${item.name}`)
      return
    }
    const [name, ...aliases] = canonical(id) ?? [`~${item.name}`]
    if (!renderers[kindOf(item)]) unsupported(kindOf(item), name)
    for (const alias of aliases) emit(alias, 'use', name)
    renderers[kindOf(item)](name, item)
  }

  // ---- Implementations ----

  const autoTraits = new Map()

  function localIds(node) {
    if (!node || typeof node !== 'object') return []
    const own = node.resolved_path && isLocal(node.resolved_path.id) ? [node.resolved_path.id] : []
    return [...own, ...Object.values(node).flatMap(localIds)]
  }

  // An implementation counts when a user can meet every type in its head.
  function isVisible({ for: self, trait }) {
    const head = localIds([self, trait && { resolved_path: trait }])
    return head.every((id) => publicPaths.has(id) || unnameable.has(id) || aliasOf(id))
  }

  function inherent(node, base, scope, after) {
    for (const item of node.items.map((id) => index[id])) {
      if (item.visibility !== 'public') continue
      member(`${base}::${item.name}`, item, scope, after)
      if (!item.inner.function) continue
      for (const [variant, text] of matchTable(item)) {
        emit(`${base}::${variant}`, `${item.name}() == ${text}`)
      }
    }
  }

  function implementation(node) {
    const self = type(node.for, {})
    const base = node.for.resolved_path ? self.replace(/<.*/s, '') : self
    const scope = { Self: self }
    const { names, where } = generics(node.generics, scope)
    if (!node.trait) {
      const context = self === base && !where ? '' : `in impl${names} ${self} ${where}`.trim()
      return inherent(node, base, scope, context)
    }
    const target = self === base ? '' : `for ${self}`
    const trait = `${node.is_negative ? '!' : ''}${path(node.trait, scope)}`
    const position = AUTO_TRAITS.indexOf(trait.replace('!', ''))
    if (position >= 0) {
      if (!autoTraits.has(self)) autoTraits.set(self, { base, target, traits: [] })
      autoTraits.get(self).traits[position] = where ? `${trait} (${where})` : trait
      return undefined
    }
    if (node.is_synthetic) return undefined
    const types = node.items
      .filter((id) => index[id]?.inner.assoc_type)
      .map((id) => `${index[id].name} = ${type(index[id].inner.assoc_type.type, scope)}`)
    const body = types.length > 0 && `{ ${types.sort().join(', ')} }`
    return emit(base, node.is_unsafe && 'unsafe', `impl${names} ${trait}`, target, where, body)
  }

  // ---- Run ----

  record(root, index[root].name, [])
  const waiting = new Set(
    items
      .filter((item) => item.crate_id === 0 && item.inner.impl && !item.inner.impl.blanket_impl)
      .map((item) => item.inner.impl),
  )
  const rendered = new Set()
  // Rendering can reveal another unnameable type, so repeat until nothing is new.
  for (let size = -1; size !== rendered.size + unnameable.size; ) {
    size = rendered.size + unnameable.size
    for (const id of [...publicPaths.keys(), ...unnameable]) {
      if (!rendered.has(id)) render(id)
      rendered.add(id)
    }
    for (const node of waiting) {
      if (!isVisible(node)) continue
      waiting.delete(node)
      implementation(node)
    }
  }
  for (const [name, id] of cycles) emit(`${name}::*`, 'use', canonical(id)[0])
  for (const { base, target, traits } of autoTraits.values()) {
    emit(base, 'auto', traits.filter(Boolean).join(', '), target)
  }
  return lines
}
