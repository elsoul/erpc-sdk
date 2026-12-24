import { expect, expectTypeOf, it } from 'vitest'
import {
  createErpcSolanaClient,
  type JsonValue,
  type SolanaAccount,
  type SolanaAccountNotification,
  type SolanaConfig,
  type SolanaLogsNotification,
  type SolanaProgramNotification,
  type SolanaSignatureNotification,
  type SolanaSlotNotification,
  type SolanaSubscriptionOptions,
} from '../src'

const { subscriptions } = createErpcSolanaClient({ apiKey: 'key' })

it('types what a listener receives and what each subscription takes', () => {
  expectTypeOf(subscriptions.slotSubscribe).parameter(0).parameter(0).toEqualTypeOf<SolanaSlotNotification>()
  expectTypeOf(subscriptions.rootSubscribe).parameter(0).parameter(0).toBeNumber()
  expectTypeOf(subscriptions.logsSubscribe).parameter(1).parameter(0).toEqualTypeOf<SolanaLogsNotification>()
  expectTypeOf(subscriptions.programSubscribe).parameter(1).parameter(0).toEqualTypeOf<SolanaProgramNotification>()
  expectTypeOf<SolanaLogsNotification>().toExtend<{
    context: { slot: number }
    value: { err: JsonValue; logs: readonly string[]; signature: string }
  }>()
  expectTypeOf<SolanaProgramNotification>().toExtend<{
    value: { account: { lamports: number; owner: string }; pubkey: string }
  }>()

  const calls = () => [
    subscriptions.signatureSubscribe('signature', (one) => {
      expectTypeOf(one).toEqualTypeOf<SolanaSignatureNotification>()
      expectTypeOf(one.value.err).toEqualTypeOf<JsonValue>()
    }, { commitment: 'confirmed' }),
    // With this option, the first notification has no `err`.
    subscriptions.signatureSubscribe('signature', ({ value }) => {
      if (value !== 'receivedSignature') expectTypeOf(value.err).toEqualTypeOf<JsonValue>()
      // @ts-expect-error The value may be the text `receivedSignature`.
      void value.err
    }, { enableReceivedNotification: true }),
    // A type that names this option may hold it.
    (options?: SolanaSubscriptionOptions) => subscriptions.signatureSubscribe('signature', ({ value }) => {
      // @ts-expect-error The value may be the text `receivedSignature`.
      void value.err
    }, options),
    // The other types are taken as before.
    (options: Record<string, unknown>) =>
      subscriptions.signatureSubscribe('signature', ({ value }) => void value.err, options),
    (options: SolanaConfig) =>
      subscriptions.signatureSubscribe('signature', ({ value }) => void value.err, options),
    (options: { readonly commitment: 'confirmed' }) =>
      subscriptions.signatureSubscribe('signature', ({ value }) => void value.err, options),
    // @ts-expect-error A node takes one address.
    subscriptions.logsSubscribe({ mentions: ['one', 'two'] }, () => {}),
    // @ts-expect-error There is no such commitment.
    subscriptions.logsSubscribe('all', () => {}, { commitment: 'soon' }),
  ]
  expect(calls).toBeTypeOf('function')
})

it('leaves the type of an account notification to the caller, and has one to name', () => {
  type Own = { value: { data: [string, string] } }
  const calls = () => [
    subscriptions.accountSubscribe('address', (one) => {
      expectTypeOf(one).toBeUnknown()
      // Every type can be named here, also one that differs from that of the SDK.
      expectTypeOf(one as Own).toEqualTypeOf<Own>()
    }),
    subscriptions.accountSubscribe<Own>('address', (one) => expectTypeOf(one).toEqualTypeOf<Own>()),
    subscriptions.accountSubscribe('address', ({ context, value }: SolanaAccountNotification) => {
      expectTypeOf(context.slot).toBeNumber()
      expectTypeOf(value).toEqualTypeOf<SolanaAccount>()
    }),
  ]
  expect(calls).toBeTypeOf('function')
  expectTypeOf<SolanaAccount>().toEqualTypeOf<SolanaProgramNotification['value']['account']>()
})
