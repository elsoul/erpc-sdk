import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { expect, it, vi } from 'vitest'
import { connectionClosed } from '../src/transport/failure'
import { NotificationRoutes } from '../src/transport/notification_routes'

const notification = (subscription: unknown, result: unknown) => (
  { jsonrpc: '2.0', method: 'notification', params: { result, subscription } } as const
)

/** The listeners of a connection. Each one writes down what it gets. */
const start = () => {
  const routes = new NotificationRoutes()
  const events: string[] = []
  const add = (name: string) => {
    const listener = ({ params }: { params: unknown }) => {
      events.push(`${name} ${(params as { result: unknown }).result}`)
    }
    return { remove: routes.add(listener, () => {}), route: (id: unknown) => routes.route(listener, id, () => {}) }
  }
  const receive = (id: unknown, result: unknown) => routes.receive(notification(id, result), () => true)
  return { add, events, receive, routes }
}

it('calls only the listeners with the id of the notification', () => {
  const { add, events, receive } = start()
  const [first, , equal] = [7, '7', 7].map((id, index) => {
    const one = add(`${index}`)
    one.route(id)
    return one
  })
  receive(7, 'a')
  receive('7', 'b')
  receive(8, 'c')
  first?.remove()
  receive(7, 'd')
  equal?.remove()
  receive(7, 'e')
  expect(events).toEqual(['0 a', '2 a', '1 b', '2 d'])
})

it('calls a listener for all in its place among those of the id', () => {
  const { add, events, receive, routes } = start()
  const removeEarly = routes.add(() => events.push('early'))
  const [first, second] = [add('first'), add('second')]
  const removeLate = routes.add(() => events.push('late'))
  const last = add('last')
  // The server may answer in another order.
  last.route(7)
  second.route(7)
  first.route(7)
  receive(7, 'a')
  receive(8, 'b')
  removeEarly()
  second.remove()
  receive(7, 'c')
  first.remove()
  last.remove()
  receive(7, 'd')
  removeLate()
  receive(7, 'e')
  expect(events).toEqual([
    'early', 'first a', 'second a', 'late', 'last a', 'early', 'late', 'first c', 'late', 'last c', 'late',
  ])
})

it('calls a listener for all once, also when the program has added it twice', () => {
  const { events, receive, routes } = start()
  const twice = () => events.push('twice')
  const removes = [routes.add(twice), routes.add(() => events.push('other')), routes.add(twice)]
  receive(7, 'a')
  expect(events).toEqual(['twice', 'other'])
  removes.at(-1)?.()
  removes.at(0)?.()
  receive(7, 'b')
  expect(events).toEqual(['twice', 'other', 'other'])
  // Added again, it comes after the others.
  routes.add(twice)
  receive(7, 'c')
  expect(events.slice(3)).toEqual(['other', 'twice'])
})

it('lets listeners for all add and remove others after a listener has ended the subscription', () => {
  const { events, receive, routes } = start()
  const last = () => {
    events.push('last')
    remove()
  }
  const remove = routes.add(last, () => {})
  routes.route(last, 7, () => {})
  routes.add(() => {
    events.push('first')
    removeSecond()
    routes.add(() => events.push('third'))
  })
  const removeSecond = routes.add(() => events.push('second'))
  receive(7, 'a')
  expect(events).toEqual(['last', 'first', 'third'])
})

it('gives a listener what has arrived with its id since its request', () => {
  const { add, events, receive } = start()
  const first = add('first')
  receive(7, 'a')
  const [second, third] = [add('second'), add('third')]
  receive(8, 'b')
  receive(7, 'c')
  third.route(7)
  receive(7, 'd')
  first.route(7)
  second.route(8)
  receive(7, 'e')
  expect(events).toEqual(['third c', 'third d', 'first a', 'first c', 'first d', 'second b', 'first e', 'third e'])
})

/** A listener whose call has failed. The answer with its id comes with `answer`. */
const giveUp = (routes: NotificationRoutes) => {
  const listener = () => {}
  routes.add(listener, () => {})()
  const unsubscribe = vi.fn()
  return { answer: (id: unknown) => routes.route(listener, id, unsubscribe), unsubscribe }
}

it.each([
  ['eth_subscribe', 0], ['transactionSubscribe', 0], ['eth_unsubscribe', 1], ['slotUnsubscribe', 1], ['getSlot', 1],
])('after `%s` of the program itself, sends %i requests for an id that nobody has', (method, count) => {
  const routes = new NotificationRoutes()
  routes.sentByProgram(method)
  const [first, next] = [giveUp(routes), giveUp(routes)]
  first.answer(7)
  expect(first.unsubscribe).toHaveBeenCalledTimes(count)
  // The next connection has none of them.
  routes.end(connectionClosed())
  next.answer(7)
  expect(next.unsubscribe).toHaveBeenCalledTimes(1)
})

it('sends nothing for a listener that it has never had, or for the id of an ended connection', () => {
  const { add, routes } = start()
  const unsubscribe = vi.fn()
  routes.route(() => {}, 7, unsubscribe)
  const late = giveUp(routes)
  add('waits')
  late.answer(8)
  routes.end(connectionClosed())
  expect([unsubscribe, late.unsubscribe].map(({ mock }) => mock.calls)).toEqual([[], []])
})

it('keeps nothing that no subscription needs', async () => {
  setFlagsFromString('--expose-gc')
  const collect = runInNewContext('gc') as () => void
  const { add, receive, routes } = start()
  routes.add(() => {})
  /** Whether a value is still there after `use`. */
  const isKept = async (use: (value: object) => void) => {
    const value = new WeakRef({})
    use(value.deref()!)
    await new Promise((resolve) => { setTimeout(resolve, 5) })
    collect()
    return value.deref() !== undefined
  }
  const [first, second] = [add('first'), add('second')]
  expect(await isKept((result) => receive(7, result))).toBe(true)
  let third = second
  expect(await isKept((result) => {
    receive(7, result)
    third = add('third')
    first.route(7)
    second.remove()
  })).toBe(false)
  expect(await isKept((result) => {
    receive(7, result)
    third.remove()
  })).toBe(false)
  expect(await isKept((result) => receive(7, result))).toBe(false)
  for (const inside of [false, true]) {
    expect(await isKept((id) => {
      const listener = () => remove()
      const remove = routes.add(listener, () => {})
      routes.route(listener, id, () => {})
      if (inside) receive(id, 'last')
      else remove()
    })).toBe(false)
  }
})
