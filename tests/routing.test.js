import test from 'node:test';import assert from 'node:assert/strict';
import {routeCable,cablePath} from '../src/routing.js';
test('cables route around intervening captures and report impossible overlap',()=>{
 const rectangles=[{x:0,y:0,width:480,height:306},{x:620,y:0,width:480,height:306},{x:1240,y:0,width:480,height:306}];
 const points=routeCable({x:490,y:56},{x:1230,y:100},rectangles);assert.ok(points);assert.ok(points.some(p=>p.y<0||p.y>306));assert.ok(cablePath(points).includes('Q'));
 assert.ok(routeCable({x:1230,y:80},{x:490,y:56},rectangles,true));
 assert.equal(routeCable({x:20,y:20},{x:100,y:100},[{x:0,y:0,width:200,height:200}]),null);
});
