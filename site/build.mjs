import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'

// The demo is the real page with made-up data, so the two cannot drift apart.
mkdirSync('_site/demo', { recursive: true })
cpSync('site/index.html', '_site/index.html')
cpSync('site/demo.js', '_site/demo/demo.js')
cpSync('web/page.js', '_site/demo/page.js')
const page = readFileSync('web/index.html', 'utf8')
const built = page.replace('<script src="/page.js"></script>', '<script src="demo.js"></script>\n<script src="page.js"></script>')
if (built === page) throw new Error('web/index.html changed: the demo script was not added.')
writeFileSync('_site/demo/index.html', built)
