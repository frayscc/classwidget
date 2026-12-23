import type { Scene, SceneObject, Vec3 } from '../../contracts/phase10/scene-model.mjs';

// Still orthographic preview with the same camera and framing as the desktop.
// Render only on selection; a depth buffer handles intersecting mesh triangles.
type Face = (a: Vec3, b: Vec3, c: Vec3) => void;
function geometry(item: SceneObject, face: Face) {
  if (item.shape === 'mesh') {
    for (const [a,b,c] of item.faces) face(item.vertices[a],item.vertices[b],item.vertices[c]);
    return;
  }
  const segments = item.shape === 'box' ? 4 : item.shape === 'star' ? 10 : 16;
  const sphere = item.shape === 'sphere';
  const rings = sphere ? 8 : 1;
  const point = (i:number, j:number):Vec3 => {
    const theta = i * Math.PI * 2 / segments + (item.shape === 'box' ? Math.PI/4 : 0);
    const phi = j * Math.PI / rings - Math.PI / 2;
    const radius = sphere ? Math.cos(phi)/2 : item.shape === 'box' ? Math.SQRT1_2
      : item.shape === 'cone' && j ? 0 : item.shape === 'star' && i%2 ? .23 : .5;
    const x = radius * Math.sin(theta), z = radius * Math.cos(theta);
    if (item.shape === 'star') return [x,z,j-.5];
    return [x,sphere ? Math.sin(phi)/2 : j-.5,z];
  };
  for (let i=0; i<segments; i++) {
    for (let j=0; j<rings; j++) {
      const a=point(i,j), b=point(i+1,j), c=point(i+1,j+1), d=point(i,j+1);
      face(a,b,c);
      face(a,c,d);
      if (!sphere) {
        face(item.shape==='star'?[0,0,-.5]:[0,-.5,0],a,b);
        face(item.shape==='star'?[0,0,.5]:[0,.5,0],c,d);
      }
    }
  }
}

export function drawScene(canvas: HTMLCanvasElement, scene: Scene) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const n=canvas.width;
  const pixels=ctx.createImageData(n,n);
  const depths=new Float32Array(n*n).fill(-Infinity);
  const lights: Vec3[]=[];
  // Bound work for models with many oversized, overlapping triangles.
  let budget=40_000_000;
  for (const item of scene.objects) {
    const [cx,cy,cz]=item.center, [w,h,d]=item.size;
    const theta=(item.yaw ?? 0)*Math.PI/180;
    const sin=Math.sin(theta), cos=Math.cos(theta);
    const project = ([a,b,c]:Vec3):Vec3 => {
      const x=cx+a*w*cos+c*d*sin, y=cy+b*h, z=cz+c*d*cos-a*w*sin;
      return [n*(.5+x/10.6),n*(.5-(y*.935-z*.355)/10.6),n*(z*.935+y*.355)/10.6];
    };
    const rgb=parseInt(item.color.slice(1),16);
    if (item.glow) lights.push(project([0,0,0]));
    geometry(item,(a,b,c)=>{
      const [x,y,z]=project(a), [bx,by,bz]=project(b), [cx,cy,cz]=project(c);
      const u=bx-x,v=by-y,k=bz-z, p=cx-x,q=cy-y,t=cz-z;
      const det=u*q-v*p;
      if (Math.abs(det)<.001) return;
      const x0=Math.max(0,Math.ceil(Math.min(x,bx,cx))), x1=Math.min(n-1,Math.floor(Math.max(x,bx,cx)));
      const y0=Math.max(0,Math.ceil(Math.min(y,by,cy))), y1=Math.min(n-1,Math.floor(Math.max(y,by,cy)));
      if(x1<x0||y1<y0) return;
      budget-=(x1-x0+1)*(y1-y0+1);
      if(budget<0) return;
      const nx=v*t-k*q, ny=k*p-u*t;
      const diffuse=Math.sign(det)*(-nx*.45-ny*.68+det*.57)/Math.hypot(nx,ny,det);
      const light=item.glow?1.13:.69+.45*Math.max(0,diffuse);
      for(let row=y0; row<=y1; row++) for(let col=x0; col<=x1; col++) {
        const f=((col-x)*q-(row-y)*p)/det, g=((row-y)*u-(col-x)*v)/det;
        if(f<0||g<0||f+g>1) continue;
        const index=row*n+col, depth=z+f*k+g*t;
        if(depth<depths[index]) continue;
        depths[index]=depth;
        pixels.data[index*4]=(rgb>>16)*light;
        pixels.data[index*4+1]=((rgb>>8)&255)*light;
        pixels.data[index*4+2]=(rgb&255)*light;
        pixels.data[index*4+3]=255;
      }
    });
  }
  ctx.putImageData(pixels,0,0);
  for (const [x,y,z] of lights) {
    if(x<0||x>=n||y<0||y>=n||depths[Math.floor(y)*n+Math.floor(x)]>z+n*.05) continue;
    const halo=ctx.createRadialGradient(x,y,0,x,y,n*.045);
    halo.addColorStop(0,'#fff6aeaa');
    halo.addColorStop(1,'#ffb93300');
    ctx.fillStyle=halo;
    ctx.fillRect(x-n*.045,y-n*.045,n*.09,n*.09);
  }
  return budget >= 0;
}
