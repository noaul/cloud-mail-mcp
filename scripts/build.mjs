import { build } from 'esbuild'
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs'
const files={'/':readFileSync('web/dist/index.html','utf8')}
files['/docs']=files['/']
for(const name of readdirSync('web/dist/assets')){
  if(!/\.(js|css)$/.test(name))throw Error('Unsupported asset: '+name)
  files['/assets/'+name]=readFileSync('web/dist/assets/'+name,'utf8')
}
export async function bundle(zone) {
  const result=await build({entryPoints:['src/index.ts'],format:'esm',platform:'browser',conditions:['workerd','worker'],external:['cloudflare:*','node:*'],
    target:'es2022',bundle:true,minify:true,define:{STATIC:JSON.stringify(files),MAIL_ZONE:JSON.stringify(zone)},write:false})
  return result.outputFiles[0].contents
}
if(import.meta.main){
  mkdirSync('dist',{recursive:true})
  writeFileSync('dist/worker.mjs',await bundle('example.org'))
}
