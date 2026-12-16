import { appendFileSync } from 'node:fs'
export async function resolve(specifier, context, next) {
  const r = await next(specifier, context)
  if (process.env.QED_GRAPH_LOG && r.url.startsWith('file:')) appendFileSync(process.env.QED_GRAPH_LOG, `${context.parentURL ?? '-'}\t${r.url}\n`)
  return r
}
