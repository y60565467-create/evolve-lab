import * as T from '../vendor/three.module.min.js'
import {GLTFLoader} from '../vendor/GLTFLoader.js'
import {group,box,cyl,leaf,bulb,glass,oak,teal,gold,iron,ivory,sign,shadow} from './draw.js'

const loader=new GLTFLoader(),cache=new Map()
async function model(parent,file,w,h,l,x=0,y=0,z=0,angle=0){
  if(!cache.has(file)) cache.set(file,loader.loadAsync('./models/'+file))
  const asset=await cache.get(file), mesh=asset.scene.clone(true)
  mesh.rotation.y=angle
  const bounds=new T.Box3().setFromObject(mesh)
  const size=bounds.getSize(new T.Vector3()),center=bounds.getCenter(new T.Vector3())
  if(Math.min(size.x,size.y,size.z)<=0)throw Error(file+' · ขนาดโมเดลไม่ถูกต้อง')
  const holder=group(parent,x,y,z)
  holder.scale.set(w/size.x,h/size.y,l/size.z)
  mesh.position.sub(new T.Vector3(center.x,bounds.min.y,center.z))
  mesh.traverse(m=>{if(m.isMesh)m.castShadow=m.receiveShadow=true})
  holder.add(mesh)
}
function cabinet(g,w,h,l){
  box(g,0,h*.49,0,w*.97,h*.96,l*.96,oak)
  for(let j=0;j<24;j++)box(g,((j+.5)/24-.5)*w,h*.49,l*.48,w/39,h*.86,.034,0xd99255)
  box(g,0,h-.04,0,w,.08,l,ivory)
  box(g,0,.06,0,w,.12,l,iron)
}
const recipes={
  barista_counter(g,{w,h,l}){cabinet(g,w,h,l)},
  cash_register(g,{w,h,l}){
    box(g,0,h*.12,0,w,h*.24,l,iron)
    box(g,0,h*.4,0,.065,h*.4,.08,iron)
    const screen=group(g,0,h*.7,0);screen.rotation.x=-.18
    box(screen,0,0,0,w,h*.53,.05,iron)
    sign(screen,0,0,.026,w*.91,h*.46,'BREW',teal)
  },
  pastry_case(g,{w,h,l}){
    cabinet(g,w,h*.34,l)
    box(g,0,h*.67,0,w,h*.66,l,glass)
    for(const x of [-1,1])for(const z of [-1,1])box(g,x*(w/2-.02),h*.64,z*(l/2-.02),.035,h*.7,.035,iron)
    for(let k=0;k<3;k++){
      const y=h*(.34+.32*k)
      box(g,0,y,0,w,.04,l,k===2?iron:ivory)
      if(k<2)for(let i=0;i<4;i++)for(const z of [-.11,.11]){
        const x=(i-1.5)*w/4
        cyl(g,x,y+.052,z,.2,.06,.2,ivory)
        leaf(g,x,y+.115,z,.18,.11,.155,k?0xe99735:0x953e27)
        cyl(g,x,y+.17,z,.063,.024,.063,k?ivory:0xe74138)
      }
    }
  },
  menu_board(g,{w,h,l}){
    for(const d of [-1,1])box(g,0,h*.47,d*l*.21,w,h*.94,.055,oak).rotation.x=-d*.22
    sign(g,0,h*.51,l*.44,w*.92,h*.67,'TODAY|Latte|Mocha|Espresso|·  ·  ·',iron,ivory)
  },
  bollard(g,{w,h,l}){
    cyl(g,0,h*.49,0,w*.74,h*.98,l*.74,iron)
    cyl(g,0,h*.77,0,w*.76,.068,l*.76,gold)
    cyl(g,0,.045,0,w,.09,l,iron)
  },
  street_lamp(g,{w,h,l}){
    cyl(g,0,.27,0,w*.7,.54,l*.7,iron)
    cyl(g,0,h/2,0,.078,h,.078,iron)
    cyl(g,0,h-.32,0,w,.37,l,bulb)
    for(const y of [h-.53,h-.1])cyl(g,0,y,0,w*1.24,.08,l*1.24,iron)
    for(const d of [-1,1])box(g,w*.46*d,h-.32,0,.022,.4,.022,iron)
  },
  street_tree(g,{w,h,l}){
    cyl(g,0,h*.32,0,.23,h*.64,.23,oak)
    cyl(g,0,.044,0,w*.72,.08,l*.72,iron)
    for(let i=0;i<26;i++){
      const a=i*2.4,r=.28*Math.sin(i/26*Math.PI)
      leaf(g,w*r*Math.cos(a),h*(.44+.45*i/26),l*r*Math.sin(a),w*.65,h*.235,l*.65,
        [0x28634a,0x397450,0x58944e,0x79ad55,0xaac854][Math.min(4,Math.floor(i/6))]).rotation.y=a
    }
  },
  ac_unit(g,{w,h,l}){
    box(g,0,h/2,0,w,h,l,0xc1cdd1)
    const vent=group(g,0,h*.5,l*.51);vent.rotation.x=Math.PI/2
    cyl(vent,0,0,0,h*.77,.04,h*.77,iron)
    for(let k=-3;k<=3;k++)box(vent,0,.03,k*.073,.5,.02,.02,ivory)
  },
  canopy(g,{w,h,l}){
    for(const x of [-1,1])for(const z of [-1,1])box(g,x*(w/2-.08),h/2,z*(l/2-.08),.09,h,.09,iron)
    box(g,0,h-.08,0,w,.16,l,ivory)
    for(let i=0;i<6;i++)for(let j=0;j<2;j++)
      box(g,(j-.5)*w*.46,h+.013,(i-2.5)*l*.16,w*.44,.025,l*.153,0x264464)
  }
}
export async function placeItem(parent,item){
  const {x,y,z,yaw,def,size,id,catalogId}=item
  const {w,h,l}=size, g=group(parent,x,y,z,yaw)
  g.name=id;g.userData={id,catalogId,floor:item.floor}
  if(def.model.file)await model(g,def.model.file,w,h,l,0,0,0,def.model.yawDeg*Math.PI/180)
  else if(recipes[def.model.recipe])recipes[def.model.recipe](g,size)
  else throw Error('ไม่มีแบบสามมิติสำหรับ '+catalogId)
  shadow(g,0,0,0,w*1.7,l*1.65)
  if(catalogId==='bookshelf'){
    for(let i=0;i<3;i++)await model(g,'books.glb',.6,.24,.21,(i%2-.5)*.21,.12+i*.45,.095)
  }
  if(catalogId==='work_table'){
    await model(g,'computerScreen.glb',.58,.43,.2,0,h,-.15)
    await model(g,'computerKeyboard.glb',.4,.03,.15,0,h,.15)
  }
  if(catalogId==='cafe_table'||catalogId==='low_table'){
    cyl(g,.12,h+.016,0,.22,.023,.22,ivory)
    cyl(g,.12,h+.079,0,.13,.11,.13,ivory)
    cyl(g,.12,h+.136,0,.112,.006,.112,0x562819)
    cyl(g,-.14,h+.08,.05,.09,.16,.09,teal)
    for(let k=0;k<4;k++)leaf(g,-.14+.06*Math.sin(k*2),h+.19,.05+.05*Math.cos(k*2),.09,.1,.09,k%2?gold:ivory)
  }
  return g
}
