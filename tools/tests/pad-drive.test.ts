// SPDX-License-Identifier: Apache-2.0
import {afterEach, expect, it, vi} from 'vitest';
import {runInNewContext} from 'node:vm';
import {inputScript} from '../launchers/inputScript.mjs';

afterEach(()=>{vi.unstubAllGlobals();vi.resetModules();});

// A game that has seen no pad asks for one only now and then, so whether a second's gesture was ever read came down to when it began.
it.each([1,20,59])('is felt by a game %i frames old from the frame the stick moves',async before=>{
  const window=new EventTarget(), navigator={getGamepads:():unknown[]=>[]};
  vi.stubGlobal('window',window);
  vi.stubGlobal('navigator',navigator);
  const {webAdapter}=await import('../../sdk/src/platform/web');
  for(let frame=0;frame<before;frame++)webAdapter.pollGamepads();
  const pending: Array<()=>void>=[], stick: number[]=[];
  const run=runInNewContext(inputScript({pad:[{from:2,to:8,axes:{0:1}}],frames:10}),{
    document:{querySelector:()=>null},window,navigator,Event,
    requestAnimationFrame:(callback:()=>void)=>pending.push(callback),
  });
  for(let frame=0;frame<12&&pending.length;frame++){
    stick.push(webAdapter.pollGamepads()[0]?.axes[0]??0);
    pending.splice(0).forEach(callback=>callback());
    await new Promise(resolve=>setImmediate(resolve));
  }
  await run;
  expect(stick.slice(0,10)).toEqual([0,0,1,1,1,1,1,1,0,0]);
});
