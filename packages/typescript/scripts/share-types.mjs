import { writeFile } from 'node:fs/promises'

// Runs in the directory of a package that is built. The build writes the declarations for
// `import` and again for `require`. TypeScript takes a class that is declared twice for two
// classes, so `import` gets the ones of `require`.
await writeFile('dist/index.d.ts', "export * from './index.cjs'\n")
