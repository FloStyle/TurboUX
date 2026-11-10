import test from 'node:test';
import assert from 'node:assert/strict';
import {moveBoxes,alignBoxes} from '../src/geometry.js';
test('group movement clamps once and preserves spacing, size and metadata',()=>{
 const boxes=[{x:20,y:30,width:80,height:40,order:3},{x:140,y:90,width:100,height:60,order:7}];
 const moved=moveBoxes(boxes,200,-100,{width:300,height:200});
 assert.deepEqual(moved,[{x:80,y:0,width:80,height:40,order:3},{x:200,y:60,width:100,height:60,order:7}]);
 assert.equal(boxes[0].x,20);
 assert.deepEqual(alignBoxes(boxes,'right').map(b=>b.x+b.width),[240,240]);
 assert.deepEqual(alignBoxes(boxes,'middle').map(b=>b.y+b.height/2),[90,90]);
});
