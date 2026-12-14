import { SWQOS_MIN_TIP_LAMPORTS, tipRecipient } from '@elsoul/erpc-sdk-swqos'
import { getTransferSolInstruction } from '@solana-program/system'
import { address, type TransactionSigner } from '@solana/kit'

// Optional. `payer` is the fee payer's signer. Append the instruction to your
// transaction message, then sign.
export function swqosTipInstruction(payer: TransactionSigner) {
  return getTransferSolInstruction({
    source: payer,
    destination: address(tipRecipient()),
    amount: SWQOS_MIN_TIP_LAMPORTS,
  })
}
