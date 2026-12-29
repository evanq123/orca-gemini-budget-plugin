import { build } from 'esbuild'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isBuiltin } from 'node:module'

process.env.GOMAXPROCS ??= '2'
const dependencies = new Set()
const common = {
  platform: 'node',
  target: 'node22',
  supported: { 'template-literal': false },
  format: 'esm',
  bundle: true,
  metafile: true,
  minify: true,
  legalComments: 'eof',
  charset: 'utf8',
  banner: {
    js: 'import {createRequire as nodeRequire} from "node:module"; const require = nodeRequire(import.meta.url); const __dirname = import.meta.dirname;'
  },
  plugins: [
    {
      name: 'rest-only',
      setup(build) {
        build.onResolve({ filter: /^google-gax$/ }, () => ({
          path: join(process.cwd(), 'scripts/gax-rest.cjs')
        }))
        build.onResolve({ filter: /^supports-color$/ }, () => ({
          path: 'no-tty',
          namespace: 'optional'
        }))
        build.onLoad({ filter: /.*/, namespace: 'optional' }, () => ({
          contents: 'module.exports = false'
        }))
        // Dependencies only use their package versions and names at runtime.
        build.onLoad({ filter: /[/\\]package\.json$/ }, async ({ path }) => {
          const { name, version } = JSON.parse(await readFile(path, 'utf8'))
          return { contents: JSON.stringify({ name, version }), loader: 'json' }
        })
      }
    }
  ]
}
await mkdir('dist', { recursive: true })
for (const entry of ['sdk', 'worker']) {
  const { metafile } = await build({
    ...common,
    entryPoints: ['src/' + entry + '.mjs'],
    external: ['./sdk.mjs'],
    outdir: 'dist',
    outExtension: { '.js': '.mjs' }
  })
  for (const output of Object.values(metafile.outputs)) {
    for (const item of output.imports) {
      if (item.external && !isBuiltin(item.path) && item.path !== './sdk.mjs')
        throw new Error('Unbundled import ' + item.path)
    }
  }
  for (const path of Object.keys(metafile.inputs)) {
    const name = path.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)(?:\/|$)/)?.[1]
    if (name) dependencies.add(name)
  }
}
const notices = []
for (const dir of [...dependencies].sort()) {
  const { name, version, license } = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'))
  const files = (await readdir(dir))
    .filter((f) => /^(licen[cs]e|notice)(\.(txt|md))?$/i.test(f))
    .sort()
  notices.push(name + ' ' + version + ' (' + license + ')')
  if (name === 'google-gax') {
    notices.push(
      'Copyright Google LLC. See the Apache License 2.0 included with @google-cloud/pubsub.'
    )
    continue
  }
  if (name === 'data-uri-to-buffer') {
    notices.push(
      (await readFile(join(dir, 'README.md'), 'utf8'))
        .split('(The MIT License)')[1]
        .split('[rfc]')[0]
        .trim()
    )
    continue
  }
  if (!files.length) throw new Error('Missing notice for ' + name)
  for (const file of files) notices.push((await readFile(join(dir, file), 'utf8')).trim())
}
// Retain copyright holders and terms while omitting optional email contacts.
const text = notices
  .join('\n\n')
  .replace(/\r\n/g, '\n')
  .replace(/ (?:<|&lt;)[^\s<>]+@[^\s<>]+(?:>|&gt;)/g, '')
await writeFile('dist/THIRD-PARTY-NOTICES.txt', text.replace(/[ \t]+$/gm, '') + '\n')
