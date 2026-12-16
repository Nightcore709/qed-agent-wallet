// Test support: imports each file named on the command line, so the hook sees everything they reach.
for (const f of process.argv.slice(2)) await import(new URL(f, `file://${process.cwd()}/`).href)
process.exit(0)
