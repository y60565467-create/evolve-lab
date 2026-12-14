import * as T from '../vendor/three.module.min.js'

export const oak=0xae6336, gold=0xf1ae54, ivory=0xfff2d1, iron=0x1e3541, teal=0x17645f
const cube=new T.BoxGeometry(),round=new T.CylinderGeometry(.5,.5,1,20)
const foliage=new T.IcosahedronGeometry(.5,1)
const materials=new Map()
export const glass=new T.MeshStandardMaterial({color:0x7bced5,transparent:true,opacity:.27,roughness:.18,depthWrite:false})
export function paint(color){
  if(color.isMaterial)return color
  if(!materials.has(color)) materials.set(color,new T.MeshStandardMaterial({color,roughness:.79}))
  return materials.get(color)
}
export function group(parent,x=0,y=0,z=0,yaw=0){
  const g=new T.Group()
  g.position.set(x,y,z);g.rotation.y=yaw
  parent.add(g)
  return g
}
function shape(parent,geometry,x,y,z,w,h,l,color){
  const m=new T.Mesh(geometry,paint(color))
  m.scale.set(w,h,l);m.position.set(x,y,z)
  m.castShadow=m.receiveShadow=!m.material.transparent
  parent.add(m)
  return m
}
export const box=(...args)=>shape(args.shift(),cube,...args)
export const cyl=(...args)=>shape(args.shift(),round,...args)
export const leaf=(...args)=>shape(args.shift(),foliage,...args)
export function sign(parent,x,y,z,w,h,text,bg=iron,fg=ivory,yaw=0){
  const c=document.createElement('canvas')
  c.width=1024;c.height=Math.round(1024*h/w)
  const ctx=c.getContext('2d')
  const hex=n=>'#'+n.toString(16).padStart(6,'0')
  ctx.fillStyle=hex(bg);ctx.fillRect(0,0,c.width,c.height)
  ctx.strokeStyle=hex(fg);ctx.lineWidth=4;ctx.strokeRect(12,12,c.width-24,c.height-24)
  ctx.textAlign='center';ctx.textBaseline='middle';ctx.fillStyle=hex(fg)
  const lines=text.split('|'),lh=c.height/(lines.length+.6)
  ctx.font='bold '+Math.floor(lh*.86)+'px Georgia, Tahoma, serif'
  lines.forEach((line,i)=>ctx.fillText(line,512,c.height*.51+(i-(lines.length-1)/2)*lh,923))
  const map=new T.CanvasTexture(c);map.colorSpace=T.SRGBColorSpace;map.anisotropy=4
  const panel=new T.Mesh(new T.PlaneGeometry(w,h),new T.MeshBasicMaterial({map}))
  panel.position.set(x,y,z);panel.rotation.y=yaw;parent.add(panel)
}
export function glow(color){
  return new T.MeshStandardMaterial({color,emissive:color,emissiveIntensity:1.35})
}
export const bulb=glow(0xffbc55)
export function shadow(g,x,y,z,w,l){
  if(!shadow.material){
    const c=document.createElement('canvas');c.width=c.height=128
    const ctx=c.getContext('2d'),grad=ctx.createRadialGradient(64,64,1,64,64,64)
    grad.addColorStop(0,'#321f1860');grad.addColorStop(.56,'#36201b36');grad.addColorStop(1,'#321c1700')
    ctx.fillStyle=grad;ctx.fillRect(0,0,128,128)
    shadow.material=new T.MeshBasicMaterial({map:new T.CanvasTexture(c),transparent:true,depthWrite:false})
    shadow.plane=new T.PlaneGeometry()
  }
  const m=new T.Mesh(shadow.plane,shadow.material)
  m.scale.set(w,l,1);m.rotation.x=-Math.PI/2;m.position.set(x,y+.006,z)
  g.add(m)
}
// Bake static repetitions in the local frame of each independently visible group.
export function batch(root){
  root.updateWorldMatrix(true,true)
  const inv=root.matrixWorld.clone().invert(),buckets=new Map()
  root.traverse(m=>{
    if(!m.isMesh||m.material.transparent||m.material.map||m.isInstancedMesh)return
    const key=m.geometry.uuid+'-'+m.material.uuid
    if(!buckets.has(key))buckets.set(key,[])
    buckets.get(key).push(m)
  })
  for(const meshes of buckets.values()){
    if(meshes.length<2)continue
    const base=meshes[0],inst=new T.InstancedMesh(base.geometry,base.material,meshes.length)
    meshes.forEach((m,i)=>{
      inst.setMatrixAt(i,new T.Matrix4().multiplyMatrices(inv,m.matrixWorld))
      m.removeFromParent()
    })
    inst.castShadow=base.castShadow;inst.receiveShadow=true
    root.add(inst)
  }
}
