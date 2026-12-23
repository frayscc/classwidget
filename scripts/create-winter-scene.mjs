// Authoring source for the bundled miniature. No network assets or scripts in the model.
import {writeFileSync} from 'node:fs';
const objects=[];
const put=(shape,center,size,color,extra={})=>objects.push({shape,center,size,color,...extra});
const orb=(x,y,z,d,c,glow=false)=>put('sphere',[x,y,z],[d,d,d],c,glow?{glow}:{});
const box=(x,y,z,w,h,d,c,yaw=0)=>put('box',[x,y,z],[w,h,d],c,{yaw});
const disk=(x,y,z,w,h,c)=>put('cylinder',[x,y,z],[w,h,w],c);
const snow='#f4faff',gold='#ffbc42',red='#d62a43',pine='#08775b';
disk(0,-3.19,0,8.54,.48,'#417990');
disk(0,-3.01,0,8.68,.11,gold);
disk(0,-2.86,0,8.8,.25,'#b6d6ec');
put('sphere',[0,-2.76,0],[8.86,.56,8.86],snow);
for(let i=0;i<20;i++){
 const a=i*Math.PI/10;
 put('sphere',[4.06*Math.sin(a),-2.72,4.06*Math.cos(a)],[.72,.33+.14*Math.cos(7*a),.72],snow);
}
// A skirt of folded boughs. Alternate lengths to leave space for the baubles.
disk(-.23,-1.73,0,.8,1.68,'#743921');
function bough(x,y,z,r,h,c,shift,coat=false) {
 const vertices=[[0,.5,0],[0,-.33,0]],faces=[];
 for(let i=0;i<32;i++){
   const a=shift+i*Math.PI/16, t=i%2?.38:.50;
   vertices.push([t*Math.sin(a),i%2?-.31:-.5,t*Math.cos(a)]);
   const j=2+(i+1)%32;
   faces.push([0,i+2,j],[1,j,i+2]);
 }
 put('mesh',[x,y,z],[2*r,h,2*r],c,{vertices,faces});
 if(!coat)return;
 for(let i=0;i<16;i++){
   const a=shift+i*Math.PI/8;
   put('sphere',[x+r*.86*Math.sin(a),y-h*.40,z+r*.86*Math.cos(a)],[r*.32,.17,r*.32],snow);
 }
}
for(let i=0;i<4;i++){
 const r=[2.79,2.26,1.73,1.15][i], h=[2.86,2.74,2.42,2.17][i],bottom=[-1.65,-.28,1,2.19][i], phase=.12+i*.26;
 bough(-.23,bottom+h/2,0,r,h,['#075449','#087057','#09815c','#16a16c'][i],phase);
 const f=[.77,.77,.78,.82][i];
 bough(-.23,bottom+h*(1-f/2)+.045,0,r*f,h*f,snow,phase,true);
 const n=18-3*i;
 for(let k=0;k<n;k++){
   const a=2*Math.PI*k/n+phase;
   const x=-.23+r*.863*Math.sin(a), z=r*.863*Math.cos(a);
   orb(x,bottom+h*.091,z,i<2?.34:.26,[red,gold,'#65d4f5','#f34a53'][k%4]);
   const b=a+Math.PI/n;
   orb(-.23+r*.865*Math.sin(b),bottom+h*.172+.043*Math.cos(5*b),r*.865*Math.cos(b),.154,'#ffe084',true);
 }
}
put('star',[-.23,4.36,.02],[1.4,1.4,.37],gold,{glow:true});
for(const [x,z,r,h] of [[-3.22,-.48,.86,3.4],[2.81,-1.24,1.08,4.24],[3.57,-.5,.54,2.7]]){
 disk(x,-2.24,z,.28,.84,'#83492b');
 for(let j=0;j<3;j++){
   const y=-2.2+j*h*.26,w=r*(1-j*.21);
   bough(x,y+h*.24,z,w,h*.48,pine,.24*j);
   bough(x,y+h*.31,z,w*.78,h*.37,snow,.24*j);
 }
}
function gift(x,z,s,color,ribbon,ang) {
 const y=-2.54+s*.43;
 box(x,y,z,s,s*.89,s,color,ang);
 box(x,y+s*.34,z,s*1.065,s*.22,s*1.065,color,ang);
 for(let i=0;i<2;i++)box(x,y,z,s*.155,s*.93,s*1.08,ribbon,ang+i*90);
 for(const k of [-1,1])put('sphere',[x+k*.135*s,y+.51*s,z],[.32*s,.19*s,.16*s],ribbon);
}
gift(-2.23,1.92,1.29,red,gold,-15);gift(-1.14,2.87,.87,'#1696a0','#ffeead',19);
gift(-2.92,1.02,.7,gold,red,8);gift(.1,2.62,.88,'#d5203e','#fff4d9',-8);
// Snowman, scarf, carrot and woolly cap
orb(2.07,-1.83,1.99,1.62,snow);orb(2.07,-.87,1.99,1.23,snow);
disk(2.07,-1.25,1.99,1.13,.23,red);
box(2.41,-1.54,2.54,.25,.66,.18,red,-18);
for(const k of [-1,1])orb(2.01+k*.21,-.76,2.527,.112,'#202737');
for(let j=0;j<2;j++)orb(2.02,-1.65-j*.36,2.782,.138,'#203145');
put('sphere',[1.94,-.913,2.608],[.215,.176,.32],'#ff7024');
disk(2.07,-.51,1.99,1.16,.16,'#ffefe1');
put('sphere',[2.07,-.40,1.99],[1.05,.77,1.04],red);orb(2.18,-.04,1.99,.31,snow);
for (const [x,z,h] of [[-3.28,.24,2.66],[3.48,.51,2.20]]){
 const y=-2.55+h;
 disk(x,y-h/2,z,.128,h,'#183147');
 disk(x,y,z,.48,.12,'#183147');
 put('box',[x,y+.3,z],[.37,.54,.37],'#ffcf6d',{yaw:34,glow:true});
 put('cone',[x,y+.72,z],[.81,.36,.81],'#173454');
 orb(x,y+.92,z,.156,gold);
}
const scene={version:1,name:'雪夜圣诞树',effect:'snow',objects};
writeFileSync(new URL('../assets/scenes/christmas.json',import.meta.url),JSON.stringify(scene,(_k,v)=>typeof v==='number'?Number(v.toFixed(5)):v)+'\n');
console.log(objects.length,'objects');
