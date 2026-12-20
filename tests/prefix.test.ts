import assert from "node:assert/strict";
import test from "node:test";
import { generatePrefix, modes, problem } from "../src/prefix";

test("all nine modes accept a fixed start and preserve total length", () => {
  for (const pattern of modes) {
    for (let i=0; i<40; i++) {
      const value=generatePrefix({pattern,startsWith:"ViP",randomLength:7});
      assert.match(value,/^vip[a-z0-9]{4}$/);
      const suffix=value.slice(3);
      if(pattern==="mixed")assert.match(suffix,/\d/);
      else assert.match(suffix,pattern.toLowerCase().endsWith("digits")?/^\d+$/:/^[a-z]+$/);
      if(pattern.startsWith("repeat"))assert.equal(new Set(suffix).size,1);
      if(/^(sequence|reverse)/.test(pattern)){
        for(let j=1;j<suffix.length;j++)assert.equal(suffix.charCodeAt(j)-suffix.charCodeAt(j-1),pattern.startsWith("reverse")?-1:1);
      }
    }
  }
});
test("mixed short prefixes contain both classes and sequences never wrap", () => {
  for(const startsWith of ["","A","1"]) {
    for(let i=0;i<100;i++)assert.match(generatePrefix({pattern:"mixed",startsWith,randomLength:2}),/^([a-z]\d|\d[a-z])$/);
  }
  assert.equal(generatePrefix({pattern:"reverseDigits",startsWith:"",randomLength:10}),"9876543210");
  assert.equal(generatePrefix({pattern:"sequenceLetters",startsWith:"x",randomLength:27}),"xabcdefghijklmnopqrstuvwxyz");
  assert.equal(generatePrefix({pattern:"letters",startsWith:"",randomLength:64}).length,64);
});
test("rejects invalid sizes, characters, and impossible combinations", () => {
  for (const randomLength of [1,1.2,65,NaN])assert(problem({pattern:"digits",startsWith:"",randomLength}));
  for (const startsWith of ["abc","别","a."])assert(problem({pattern:"letters",startsWith,randomLength:3}));
  assert.throws(()=>generatePrefix({pattern:"sequenceDigits",startsWith:"",randomLength:11}));
  assert.throws(()=>generatePrefix({pattern:"reverseLetters",startsWith:"",randomLength:27}));
});
