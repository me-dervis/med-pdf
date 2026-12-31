// Araç listesini arayüzle ortak kaynaktan (src/shared/tools.ts) çekirdeğe aktarır: node uyg/betik/araclar.mjs
import { writeFileSync } from 'node:fs'
import { TOOLS } from '../../src/shared/tools.ts'
writeFileSync('uyg/cekirdek/src/araclar/araclar.json', `[\n${TOOLS.map((t) => JSON.stringify(t)).join(',\n')}\n]\n`)
