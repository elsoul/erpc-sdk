import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

it('shows an editor which Avalanche methods newer versions of AvalancheGo do not have', () => {
  const path = fileURLToPath(new URL('../src/avalanche.ts', import.meta.url))
  const program = ts.createProgram([path], {
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    target: ts.ScriptTarget.ES2022,
  })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(path)!
  const deprecated = (name: string) => {
    const client = checker.getExportsOfModule(checker.getSymbolAtLocation(source)!)
      .find((symbol) => symbol.name === name)!
    return checker.getPropertiesOfType(checker.getDeclaredTypeOfSymbol(client))
      .flatMap((namespace) => checker
        .getPropertiesOfType(checker.getTypeOfSymbolAtLocation(namespace, source))
        .filter((method) => method.getJsDocTags(checker).some((tag) => tag.name === 'deprecated'))
        .map((method) => `${namespace.name}.${method.name}`))
      .sort()
  }

  for (const client of ['ErpcAvalancheClient', 'TypedErpcAvalancheClient']) {
    expect(deprecated(client)).toEqual([
      'avax.getAtomicTxStatus',
      'pChain.getBalance',
      'pChain.getStake',
      'xChain.buildGenesis',
      'xChain.getAllBalances',
      'xChain.getBalance',
      'xChain.getTxStatus',
    ])
  }
}, 60_000)
