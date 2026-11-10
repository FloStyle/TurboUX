import test from 'node:test';
import assert from 'node:assert/strict';
import {moveBoxes,alignBoxes,snapMove} from '../src/geometry.js';
test('group movement clamps once and preserves spacing, size and metadata',()=>{
 const boxes=[{x:20,y:30,width:80,height:40,order:3},{x:140,y:90,width:100,height:60,order:7}];
 const moved=moveBoxes(boxes,200,-100,{width:300,height:200});
 assert.deepEqual(moved,[{x:80,y:0,width:80,height:40,order:3},{x:200,y:60,width:100,height:60,order:7}]);
 assert.equal(boxes[0].x,20);
 assert.deepEqual(alignBoxes(boxes,'right').map(b=>b.x+b.width),[240,240]);
 assert.deepEqual(alignBoxes(boxes,'middle').map(b=>b.y+b.height/2),[90,90]);
});

test('alignment snapping uses document units without altering box sizes',()=>{const boxes=[{x:10,y:20,width:100,height:40}],target={x:200,y:100,width:80,height:80};const result=snapMove(boxes,87,2,[target],{width:1920,height:1080},5);assert.equal(result.dx,90);assert.equal(result.x,200);assert.equal(result.dy,2);assert.equal(result.y,undefined);});
