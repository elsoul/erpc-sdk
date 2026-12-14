// Package swqos sends signed Solana transactions to SWQoS Premium entries
// over QUIC.
//
// The package only carries bytes the caller already signed: it never holds a
// wallet, and the QUIC identity (Identity) is a connection credential that
// never signs a transaction. The default provider is erpc_swqos.
//
//	client, err := swqos.Connect(ctx, swqos.Config{
//		IdentityEnv: "ERPC_SWQOS_IDENTITY",
//		Regions:     []swqos.Region{swqos.Frankfurt, swqos.Amsterdam},
//	})
//	if err != nil {
//		return err
//	}
//	defer client.Close()
//	receipt, err := client.Send(ctx, signedTransaction) // handed to QUIC
//	if err != nil {
//		return err
//	}
//	err = receipt.Acknowledged(ctx) // the entry's QUIC stack has the bytes
//	landing, err := swqos.Confirm(ctx, rpcClient.Solana, receipt, swqos.ConfirmOptions{}) // did it land
//
// The package lives in the same module as the root erpc package but is a
// separate import, so programs that only import the root package do not build
// the QUIC dependency.
package swqos
