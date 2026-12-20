// Shared between the Worker and the browser. Only ASCII characters enter generated addresses.
export const modes = ['mixed','letters','digits','repeatLetters','repeatDigits','sequenceLetters','sequenceDigits','reverseLetters','reverseDigits'] as const
export type PrefixMode = typeof modes[number]
export type Preferences = { pattern:PrefixMode, startsWith:string, randomLength:number }
const letters='abcdefghijklmnopqrstuvwxyz'
const digits='0123456789'

function pick(pool:string):string {
  const byte=new Uint8Array(1)
  const ceiling=256-(256%pool.length)
  do { crypto.getRandomValues(byte) } while(byte[0]>=ceiling)
  return pool[byte[0]%pool.length]
}

export function problem({pattern,startsWith,randomLength}:Preferences) {
  if(!Number.isInteger(randomLength)||randomLength<2||randomLength>64)return '前缀总长度须为 2 至 64 位整数'
  if(!/^[a-z0-9]*$/i.test(startsWith))return '固定开头只能包含英文字母和数字'
  const n=randomLength-startsWith.length
  if(n<1)return '固定开头后至少留一位用于生成'
  if(pattern.startsWith('sequence')||pattern.startsWith('reverse')){
    const limit=pattern.endsWith('Digits')?10:26
    if(n>limit)return '连续部分最多 '+limit+' 位，请缩短总长度或增加固定开头'
  }
  return ''
}

export function generatePrefix(prefs:Preferences):string {
  const error=problem(prefs)
  if(error)throw new Error(error)
  const {pattern,randomLength}=prefs
  const start=prefs.startsWith.toLowerCase()
  const n=randomLength-start.length
  const pool=pattern.endsWith('Digits')||pattern==='digits'?digits:letters
  if(pattern.startsWith('repeat'))return start+pick(pool).repeat(n)
  if(pattern.startsWith('sequence')||pattern.startsWith('reverse')){
    const i=pool.indexOf(pick(pool.slice(0,pool.length-n+1)))
    const run=pool.slice(i,i+n)
    return start+(pattern.startsWith('reverse')?[...run].reverse().join(''):run)
  }
  if(pattern==='mixed'){
    // Include both classes even on two-character addresses.
    const values=Array.from({length:n},()=>pick(letters+digits))
    const pos=crypto.getRandomValues(new Uint32Array(1))[0]%n
    if(!/[a-z]/.test(start))values[pos]=pick(letters)
    if(!/[0-9]/.test(start))values[(pos+1)%n]=pick(digits)
    return start+values.join('')
  }
  return start+Array.from({length:n},()=>pick(pool)).join('')
}
